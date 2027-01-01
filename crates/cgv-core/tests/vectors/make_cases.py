"""Writes cases.json, next to this file: the inputs every binding of the core must answer identically.

Each case is {name, op, input, expect?}. `expect` holds hand-written facts about the answer
(JSON Pointer -> value), so the recorded answers in expected.json are not the only check.

    python3 crates/cgv-core/tests/vectors/make_cases.py
"""
import copy
import json
import random
from pathlib import Path
from urllib.parse import quote

ONTOLOGY = {
    "ref": {"system": "aoe", "ontology_id": "account-taxonomy", "version": "v1.0.0"},
    "classes": [
        {"iri": "Account", "label": "Account", "labelProperty": "name"},
        {"iri": "CustomerAccount", "label": "Customer Account"},
        {"iri": "VendorAccount", "label": "Vendor Account"},
        {"iri": "TierOneCustomer", "label": "Tier One Customer"},
    ],
    "subClassEdges": [
        {"subClass": "CustomerAccount", "superClass": "Account", "confidence": 1.0},
        {"subClass": "VendorAccount", "superClass": "Account", "confidence": 1.0},
        {"subClass": "TierOneCustomer", "superClass": "CustomerAccount", "confidence": 1.0},
    ],
    "properties": [
        {"iri": "riskScore", "label": "Risk Score", "kind": "datatype",
         "domain": ["Account"], "range": ["number"], "nullable": True},
        {"iri": "tier", "label": "Customer Tier", "kind": "datatype",
         "domain": ["CustomerAccount"], "range": ["string"], "nullable": False},
        {"iri": "transfersTo", "label": "Transfers To", "kind": "object",
         "domain": ["Account"], "range": ["Account"]},
    ],
}

BASE = {
    "specVersion": "1.0",
    "id": "spec-account-risk",
    "label": "Account Risk View",
    "ontologyRef": {"system": "aoe", "ontology_id": "account-taxonomy", "version": "v1.0.0"},
    "palette": {"mode": "treeColors", "theme": "dark", "seed": 42},
    "styles": {
        "classes": {
            "Account": {"color": "#4e79a7", "shape": "circle", "icon": "user"},
            "CustomerAccount": {"shape": "square", "labelAttribute": "name"},
        },
        "relationships": {"transfersTo": {"color": "#9aa0a6", "width": 2, "lineStyle": "solid"}},
        "rules": [
            {
                "id": "high-risk",
                "label": "High Risk Account",
                "scope": "node",
                "class": "Account",
                "when": {"property": "riskScore", "op": ">=", "value": 0.8,
                         "missing": {"policy": "notEvaluated"}},
                "apply": {"mode": "modulate",
                          "modulate": {"mix": "semantic.bad", "amount": 0.5},
                          "borderColor": "semantic.bad"},
            }
        ],
    },
    "layout": {"algorithm": "forceAtlas2", "seed": 42},
}


def mutate(fn):
    spec = copy.deepcopy(BASE)
    fn(spec)
    return spec


def rule(s):
    return s["styles"]["rules"][0]


def dup_rule(s):
    s["styles"]["rules"].append(copy.deepcopy(rule(s)))


def second_rule(**fields):
    def fn(s):
        s["styles"]["rules"].append({"id": "r2", "label": "Second", "scope": "node", "apply": {"color": "#fff"}, **fields})
    return fn


# (name, spec, valid?) — the first twenty are the specs the two existing validators were compared on.
SPECS = [
    ("valid base spec", BASE, True),
    ("top-level key 'collections'", mutate(lambda s: s.update(collections=["accounts"])), False),
    ("ontologyRef.system = 'cdf'", mutate(lambda s: s["ontologyRef"].update(system="cdf")), True),
    ("id removed", mutate(lambda s: s.pop("id")), False),
    ("duplicate rule id", mutate(dup_rule), False),
    ("rule op '=='", mutate(lambda s: rule(s)["when"].update(op="==")), False),
    ("class shape 'star'", mutate(lambda s: s["styles"]["classes"]["Account"].update(shape="star")), False),
    ("unknown class 'Acount'", mutate(lambda s: s["styles"]["classes"].update(Acount={"shape": "circle"})), False),
    ("unknown top-level key 'foo'", mutate(lambda s: s.update(foo=1)), False),
    ("class size = 'big' (wrong type)", mutate(lambda s: s["styles"]["classes"]["Account"].update(size="big")), False),
    ("rule on unknown property", mutate(lambda s: rule(s)["when"].update(property="riskScor")), False),
    ("palette.mode = 'rainbow'", mutate(lambda s: s["palette"].update(mode="rainbow")), False),
    ("layout.seed = 'abc' (wrong type)", mutate(lambda s: s["layout"].update(seed="abc")), False),
    ("specVersion '1.1'", mutate(lambda s: s.update(specVersion="1.1")), False),
    ("label = 5 (wrong type)", mutate(lambda s: s.update(label=5)), False),
    ("relationship width = -1", mutate(lambda s: s["styles"]["relationships"]["transfersTo"].update(width=-1)), False),
    ("rule missing-policy removed (nullable property)", mutate(lambda s: rule(s)["when"].pop("missing")), False),
    ("rule apply.mode = 'replace'", mutate(lambda s: rule(s)["apply"].update(mode="replace")), False),
    ("class color = 'not-a-colour'", mutate(lambda s: s["styles"]["classes"]["Account"].update(color="not-a-colour")), True),
    ("rule label removed", mutate(lambda s: rule(s).pop("label")), False),
    # Checks that only one of the two existing validators has, or that neither test suite pins.
    ("control reference written as $ref", mutate(lambda s: rule(s)["when"].update(value={"$ref": "#/controls/t"})), False),
    ("icon with fa6-solid: prefix", mutate(lambda s: s["styles"]["classes"]["Account"].update(icon="fa6-solid:user")), False),
    ("class key with collection prefix", mutate(lambda s: s["styles"]["classes"].update({"accounts:Account": {"shape": "circle"}})), False),
    ("cross-scope rule property", mutate(second_rule(when={"property": "source.riskScore", "op": ">", "value": 1})), False),
    ("rule class outside property domain", mutate(second_rule(**{"class": "VendorAccount", "when": {"property": "tier", "op": "=", "value": "gold"}})), False),
    ("rule on unknown class", mutate(lambda s: rule(s).update({"class": "Acount"})), False),
    ("binding where uses collection: and ==", mutate(lambda s: s.update(bindings=[{"id": "b", "label": "B", "select": {"scope": "node", "where": "collection:accounts AND tier == 'gold'"}, "effect": {"tier": "paint"}}])), False),
    ("working ontology version (warning only)", mutate(lambda s: s["ontologyRef"].update(version="working")), True),
    ("colour without shape or icon (warning only)", mutate(lambda s: s["styles"]["classes"].update(VendorAccount={"color": "#e15759"})), True),
    ("seed 42.0 is an integer", mutate(lambda s: s["layout"].update(seed=42.0)), True),
    ("seed 42.5 is not", mutate(lambda s: s["layout"].update(seed=42.5)), False),
    ("spec is an array", [], False),
]

cases = []
for name, spec, valid in SPECS:
    cases.append({"name": f"validate: {name}", "op": "validateSpec",
                  "input": {"spec": spec, "ontology": ONTOLOGY}, "expect": {"/ok/valid": valid}})
cases.append({"name": "validate: unknown class passes when no ontology is given", "op": "validateSpec",
              "input": {"spec": SPECS[7][1]}, "expect": {"/ok/valid": True}})

def warns(name, change, *found):
    """A valid spec with these warnings, by code and path, in this order."""
    expect = {"/ok/valid": True, f"/ok/warnings/{len(found)}": None}
    for i, (code, path) in enumerate(found):
        expect |= {f"/ok/warnings/{i}/code": code, f"/ok/warnings/{i}/path": path}
    cases.append({"name": f"validate: {name}", "op": "validateSpec",
                  "input": {"spec": mutate(change), "ontology": ONTOLOGY}, "expect": expect})

# The slots that spec 1.0 keeps and nothing executes (CGV-CC-6).
SLOTS = {
    "analytics": [{"id": "a", "algorithm": "pageRank", "writeTo": "_rank"}],
    "bindings": [{"id": "b", "label": "B", "select": {"scope": "node", "where": "tier = 'gold'"}, "effect": {"tier": "paint"}}],
    "composition": {"visibility": "and"},
    "describe": {"generated": True},
    "layers": [{"id": "l", "kind": "graph"}],
}
for slot, value in SLOTS.items():
    warns(f"populated {slot} is not executed", lambda s: s.update({slot: value}), ("UNEXECUTED_SLOT", f"/{slot}"))
warns("empty slots say nothing", lambda s: s.update({slot: type(value)() for slot, value in SLOTS.items()}))

def icons_named(s):
    s["styles"]["classes"]["Account"]["icon"] = "usr"
    s["styles"]["classes"]["CustomerAccount"]["icon"] = "none"
    s["styles"]["classes"]["TierOneCustomer"] = {"icon": "mdi:user"}
    s["styles"]["classes"]["VendorAccount"] = {"icon": "person"}
    s["styles"]["rules"][0]["apply"]["icon"] = "spaceship"
warns("icons that are not in the set", icons_named,
      ("UNKNOWN_ICON", "/styles/classes/Account/icon"), ("UNKNOWN_ICON", "/styles/classes/TierOneCustomer/icon"),
      ("UNKNOWN_ICON", "/styles/classes/VendorAccount/icon"),
      ("UNKNOWN_ICON", "/styles/rules/0/apply/icon"))
warns("a colour with the icon none is a hue only",
      lambda s: s["styles"]["classes"].update(VendorAccount={"color": "#112233", "icon": "none"}),
      ("HUE_ONLY_ENCODING", "/styles/classes/VendorAccount"))
cases.append({"name": "icon names", "op": "iconNames", "input": {}, "expect": {"/ok/0": "account"}})

IGNORED = "SETTING_WITHOUT_EFFECT"

def ignored_settings(s):
    s["palette"]["mode"] = "categorical"
    s["layout"]["policy"] = "reflow"
    s["legend"] = {"generated": False, "position": "top-left"}
    s["styles"]["defaults"] = {"partialAttributeStyle": "muted"}
    s["styles"]["relationships"]["transfersTo"]["hoverInfoAttributes"] = ["amount"]

warns("settings without effect", ignored_settings,
      (IGNORED, "/layout/policy"), (IGNORED, "/legend/generated"), (IGNORED, "/legend/position"),
      (IGNORED, "/palette/mode"), (IGNORED, "/styles/defaults/partialAttributeStyle"),
      (IGNORED, "/styles/relationships/transfersTo/hoverInfoAttributes"))

def said_anyway(s):
    s["palette"]["mode"] = "treeColors"
    s["layout"]["policy"] = "frozen"
    s["legend"] = {"generated": True}

warns("settings that say what is done anyway", said_anyway)

def ignored_in_rules(s):
    risk = {"property": "riskScore", "op": ">", "value": 1}
    everything = {"borderColor": "#000", "icon": "user", "shape": "circle", "size": 3, "width": 2, "lineStyle": "dotted"}
    s["styles"]["rules"] = [
        {"id": "node", "label": "N", "scope": "node", "when": {**risk, "missing": {"policy": "hideAboveZero"}}, "apply": everything},
        {"id": "edge", "label": "E", "scope": "edge", "when": {**risk, "missing": {"policy": "treatAs"}}, "apply": everything},
        {"id": "both", "label": "B", "scope": "edge",
         "when": {**risk, "missing": {"policy": "treatAs", "value": 0, "style": "muted", "report": False}},
         "apply": {"mode": "modulate", "modulate": {"mix": "#f00000", "amount": 0.5}, "color": "#00f000"}},
        {"id": "no-mode", "label": "M", "scope": "node", "when": {**risk, "missing": {"policy": "show", "report": True}},
         "apply": {"modulate": {"mix": "#f00000", "amount": 0.5}, "color": "#00f000"}},
        {"id": "no-mix", "label": "X", "scope": "node", "when": {**risk, "missing": {"policy": "hide"}},
         "apply": {"mode": "modulate"}},
    ]

warns("parts of a rule without effect", ignored_in_rules, *((IGNORED, f"/styles/rules/{path}") for path in (
    "0/apply/lineStyle", "0/apply/width", "0/when/missing/policy",
    "1/apply/borderColor", "1/apply/icon", "1/apply/shape", "1/apply/size", "1/when/missing/policy",
    "2/apply/color", "2/when/missing/report", "2/when/missing/style",
    "3/apply/modulate", "4/apply/mode")))

# The class of an edge rule is matched with the relationship of an edge, so that is what it must name.
# Sources draw relationships that no ontology declares: another name is a warning.
def edge_rule(cls):
    return second_rule(**{"scope": "edge", "class": cls, "when": {"property": "tier", "op": "=", "value": "gold"},
                          "apply": {"color": "#ff0000"}})

warns("edge rule on a relationship", edge_rule("transfersTo"))
warns("edge rule on an unknown relationship", edge_rule("transferTo"), ("UNKNOWN_RELATIONSHIP", "/styles/rules/1/class"))
cases[-1]["expect"]["/ok/warnings/0/suggestion"] = "Did you mean \"transfersTo\"?"
warns("edge rule on a class", edge_rule("Account"), ("UNKNOWN_RELATIONSHIP", "/styles/rules/1/class"))

# The key of a relationship style is matched the same way.
def edge_style(name):
    return lambda s: s["styles"]["relationships"].update({name: {"color": "#ff0000"}})

warns("style of an unknown relationship", edge_style("transferTo"),
      ("UNKNOWN_RELATIONSHIP", "/styles/relationships/transferTo"))
cases[-1]["expect"]["/ok/warnings/0/suggestion"] = "Did you mean \"transfersTo\"?"
warns("style of a relationship that is a class", edge_style("Account"),
      ("UNKNOWN_RELATIONSHIP", "/styles/relationships/Account"))
# A source can draw an edge for a property with a value, such as a join key.
warns("edge rule and style on a property with a value",
      lambda s: (edge_rule("riskScore")(s), edge_style("riskScore")(s)))

# The core draws these itself, so no ontology needs to declare them.
for drawn in ("http://www.w3.org/2000/01/rdf-schema#subClassOf", "http://www.w3.org/1999/02/22-rdf-syntax-ns#type", "urn:cdf:fn#shortestPath"):
    warns(f"edge rule and style on {drawn}", lambda s: (edge_rule(drawn)(s), edge_style(drawn)(s)))

warns("another seed for the palette than for the layout", lambda s: s["palette"].update(seed=7),
      (IGNORED, "/palette/seed"))
warns("a seed for the palette alone", lambda s: s["layout"].pop("seed"))
warns("a default node color", lambda s: s["styles"].update(defaults={"nodeColor": "#ff0000"}),
      (IGNORED, "/styles/defaults/nodeColor"))

def edge_colours(*colours):
    """Edge rules that set, and one that mixes, these colours."""
    def fn(s):
        s["styles"]["rules"] = [
            {"id": f"r{i}", "label": "R", "scope": "edge", "when": {"property": "tier", "op": "notNull"}, "apply": {"color": c}}
            for i, c in enumerate(colours)]
        s["styles"]["rules"].append({**s["styles"]["rules"][0], "id": "mix",
                                     "apply": {"mode": "modulate", "modulate": {"mix": colours[-1], "amount": 0.5}}})
    return fn

UNREADABLE = "UNREADABLE_COLOR"
warns("colours that can be read", edge_colours("#f00", "#FF0000", "semantic.bad", "semantic.edge", "#abc"))
warns("colours that cannot be read", edge_colours("red", "bad", "ff0000", "rgb(255, 0, 0)", "#ff000080", "semantic.worse"),
      *((UNREADABLE, f"/styles/rules/{path}") for path in (
          "0/apply/color", "1/apply/color", "2/apply/color", "3/apply/color", "4/apply/color", "5/apply/color",
          "6/apply/modulate/mix")))
cases[-1]["expect"] |= {"/ok/warnings/0/suggestion": None, "/ok/warnings/1/suggestion": "Did you mean \"semantic.bad\"?",
                        "/ok/warnings/2/suggestion": "Did you mean \"#ff0000\"?"}

def colours_elsewhere(s):
    s["palette"]["semantic"] = {"own": "#123", "good": "green", "warn": "semantic.own"}
    s["styles"]["defaults"] = {"edgeColor": "grey", "unknownClassColor": ""}
    s["styles"]["classes"]["Account"].update(color="semantic.own", borderColor="navy")
    s["styles"]["relationships"]["transfersTo"]["color"] = "orange"

warns("colours that cannot be read, outside the rules", colours_elsewhere,
      *((UNREADABLE, path) for path in (
          "/palette/semantic/good", "/palette/semantic/warn", "/styles/classes/Account/borderColor",
          "/styles/defaults/edgeColor", "/styles/relationships/transfersTo/color")))

# --- canonical order -------------------------------------------------------------------
def order_case(name, ids, edges, expect):
    cases.append({"name": f"order: {name}", "op": "canonicalOrder",
                  "input": {"nodes": ids, "edges": edges}, "expect": expect})

mixed = ["a", "B", "Z", "_1", "é", "10", "9"]
order_case("digits, capitals, underscore, lower case, accents", mixed, [],
           {"/ok/nodeOrder": [mixed.index(x) for x in ["10", "9", "B", "Z", "_1", "a", "é"]]})
# U+E000 < U+FF5E < U+1F600 by code point; UTF-16 code units would put U+1F600 first.
order_case("character outside the basic plane sorts last", ["x～", "x\U0001f600", "x"], [],
           {"/ok/nodeOrder": [2, 0, 1]})
order_case("edges sort by id, then source, then target; dangling edges drop",
           ["n2", "n1", "n3"],
           [["e2", "n1", "n2"], ["e1", "n2", "n3"], ["e1", "n1", "n3"], ["e0", "n1", "missing"], ["e1", "n1", "n2"]],
           {"/ok/nodeOrder": [1, 0, 2], "/ok/edgeOrder": [4, 2, 1, 0], "/ok/droppedEdges": 1})
order_case("empty graph", [], [], {"/ok/nodeOrder": [], "/ok/edgeOrder": [], "/ok/droppedEdges": 0})

# --- identity --------------------------------------------------------------------------
def mint(name, expect, **inp):
    cases.append({"name": f"identity: {name}", "op": "mintConceptualId", "input": inp, "expect": expect})

canonical = lambda i: {"/ok/id": i, "/ok/identityKind": "canonical"}
mint("composite key, reserved characters encoded",
     canonical("urn:cgv:Account:region=us%2Fwest&accountNo=A%26B%3D1"),
     rootClass="Account", identityKeys=["region", "accountNo"], attributes={"region": "us/west", "accountNo": "A&B=1"})
mint("tenant scope", canonical("urn:cgv:Account:tenant=tenant-a:accountNo=42"),
     rootClass="Account", identityKeys=["accountNo"], attributes={"accountNo": "42"}, tenantId="tenant-a")
mint("integer key", canonical("urn:cgv:Account:accountNo=42"),
     rootClass="Account", identityKeys=["accountNo"], attributes={"accountNo": 42})
mint("whole-number float key equals the integer", canonical("urn:cgv:Account:accountNo=42"),
     rootClass="Account", identityKeys=["accountNo"], attributes={"accountNo": 42.0})
for n, number in enumerate((2**64, 2**64 + 1, -(2**63) - 1)):
    mint(f"a number too large to be read exactly is ephemeral, {n + 1}", {"/ok/identityKind": "ephemeral"},
         rootClass="Account", identityKeys=["accountNo"], attributes={"accountNo": number}, ephemeralSeed=f"row-{n}")
mint("a large float has lost nothing", canonical("urn:cgv:Account:accountNo=1e%2B25"),
     rootClass="Account", identityKeys=["accountNo"], attributes={"accountNo": 1e25})
mint("the same number as text is exact", canonical("urn:cgv:Account:accountNo=18446744073709551617"),
     rootClass="Account", identityKeys=["accountNo"], attributes={"accountNo": str(2**64 + 1)})
mint("boolean key", canonical("urn:cgv:Flag:on=true"),
     rootClass="Flag", identityKeys=["on"], attributes={"on": True})
mint("non-ASCII key value and class IRI", canonical("urn:cgv:http%3A%2F%2Fex.org%2FKonto:name=Caf%C3%A9%20%F0%9F%98%80"),
     rootClass="http://ex.org/Konto", identityKeys=["name"], attributes={"name": "Café 😀"})
mint("null key value is ephemeral", {"/ok/identityKind": "ephemeral"},
     rootClass="Account", identityKeys=["region", "accountNo"], attributes={"region": "us", "accountNo": None})
mint("empty key value is ephemeral", {"/ok/identityKind": "ephemeral"},
     rootClass="Account", identityKeys=["accountNo"], attributes={"accountNo": ""})
mint("no declared keys is ephemeral", {"/ok/identityKind": "ephemeral"},
     rootClass="Account", identityKeys=[], attributes={"b": 1, "a": "x"})
mint("no declared keys, attributes in another order (same id as previous)", {"/ok/identityKind": "ephemeral"},
     rootClass="Account", identityKeys=[], attributes={"a": "x", "b": 1.0})
mint("ephemeral from an explicit seed", {"/ok/identityKind": "ephemeral"},
     rootClass="Account", identityKeys=[], attributes={}, ephemeralSeed="row-17")

def root(name, cls, edges, expect):
    cases.append({"name": f"identity: root class, {name}", "op": "findRootClass",
                  "input": {"classIri": cls, "subClassEdges": [{"subClass": a, "superClass": b} for a, b in edges]},
                  "expect": {"/ok": expect}})

tax = [("CustomerAccount", "Account"), ("TierOneCustomer", "CustomerAccount")]
root("two levels down", "TierOneCustomer", tax, "Account")
root("already a root", "Account", tax, "Account")
root("two roots, smallest wins", "Hybrid", [("Hybrid", "Vendor"), ("Hybrid", "Customer")], "Customer")
root("cycle", "A", [("A", "B"), ("B", "A")], "A")

cases.append({"name": "identity: edge id", "op": "mintConceptualEdgeId",
              "input": {"propertyIri": "transfersTo", "sourceId": "urn:cgv:Account:id=1", "targetId": "urn:cgv:Account:id=2"},
              "expect": {"/ok": "urn:cgv:edge:transfersTo:urn:cgv:Account:id=1->urn:cgv:Account:id=2"}})
cases.append({"name": "identity: edge id with discriminator", "op": "mintConceptualEdgeId",
              "input": {"propertyIri": "http://ex.org/p", "sourceId": "s", "targetId": "t", "discriminator": "2026/01"},
              "expect": {"/ok": "urn:cgv:edge:http%3A%2F%2Fex.org%2Fp:s->t#2026%2F01"}})

# --- layout ----------------------------------------------------------------------------
def layout(name, ids, edges, algorithm, seed, expect=None):
    cases.append({"name": f"layout: {name}", "op": "layout",
                  "input": {"nodes": ids, "edges": edges, "algorithm": algorithm, "seed": seed},
                  **({"expect": expect} if expect else {})})

five = ["n3", "n1", "n5", "n2", "n4"]
five_edges = [["e1", "n1", "n2"], ["e2", "n2", "n3"], ["e3", "n3", "n1"], ["e4", "n4", "n5"]]
layout("grid, five nodes", five, five_edges, "grid", 42,
       {"/ok/ids": ["n1", "n2", "n3", "n4", "n5"], "/ok/xy": [0, 0, 100, 0, 200, 0, 0, 100, 100, 100]})
layout("circular, five nodes", five, five_edges, "circular", 42)
layout("force, five nodes, seed 42", five, five_edges, "forceAtlas2", 42)
layout("force, five nodes, seed 7", five, five_edges, "forceAtlas2", 7)
layout("force, same graph given in another order (same answer as seed 42)",
       list(reversed(five)), list(reversed(five_edges)), "forceAtlas2", 42)
layout("barnes-hut, five nodes, seed 42", five, five_edges, "barnesHut", 42,
       {"/ok/ids": ["n1", "n2", "n3", "n4", "n5"]})
layout("barnes-hut, five nodes, seed 7", five, five_edges, "barnesHut", 7)
layout("barnes-hut, nodes shuffled", list(reversed(five)), list(reversed(five_edges)), "barnesHut", 42)
layout("linlog, five nodes, seed 42", five, five_edges, "linLog", 42,
       {"/ok/ids": ["n1", "n2", "n3", "n4", "n5"]})
layout("radial, five nodes, seed 42", five, five_edges, "radial", 42, {"/ok/ids": ["n1", "n2", "n3", "n4", "n5"]})
layout("radial, five nodes, seed 7", five, five_edges, "radial", 7)
layout("layered dag, chain", ["c", "a", "b"], [["e2", "b", "c"], ["e1", "a", "b"]], "layeredDag", 1,
       {"/ok/ids": ["a", "b", "c"], "/ok/xy": [0, 0, 0, 100, 0, 200]})
layout("layered dag, two roots", ["b", "a", "c"], [["e", "a", "c"], ["f", "b", "c"]], "layeredDag", 4,
       {"/ok/ids": ["a", "b", "c"], "/ok/xy": [0, 0, 100, 0, 0, 100]})
layout("single node", ["only"], [], "forceAtlas2", 42, {"/ok/xy": [0, 0]})

rng = random.Random(20261211)
ids = [f"urn:cgv:Account:id={i}" for i in range(300)]
rng.shuffle(ids)
edges = [[f"e{i}", rng.choice(ids), rng.choice(ids)] for i in range(600)]
layout("force, 300 nodes and 600 edges", ids, edges, "forceAtlas2", 42)
layout("circular, 300 nodes", ids, [], "circular", 1)

# --- arranging a graph on screen ----------------------------------------------------------
def arrange(name, nodes, edges, algorithm, seed=42, expect=None):
    cases.append({"name": f"arrange: {name}", "op": "arrange",
                  "input": {"nodes": nodes, "edges": edges, "algorithm": algorithm, "seed": seed},
                  **({"expect": expect} if expect else {})})

arrange("grid, five nodes", [{"id": i, "room": 10} for i in five], five_edges, "grid", 42,
        {"/ok/ids": ["n1", "n2", "n3", "n4", "n5"], "/ok/xy": [-20, 10, 0, 10, 20, 10, -20, -10, 0, -10]})
arrange("layered, chain with a pin", [{"id": "c", "room": 10}, {"id": "a", "room": 10},
                                      {"id": "b", "room": 10, "pin": {"x": 500, "y": 7}}],
        [["e2", "b", "c"], ["e1", "a", "b"]], "layeredDag", 42, {"/ok/xy": [0, 60, 500, 7, 0, -60]})
arrange("unknown name", [], [], "spiral")
arrange("no room", [{"id": "a", "room": 0}], [], "circular", 42, {"/error": "node a needs a room above 0"})
sized = [{"id": i, "room": 12 + n % 7 * 3, **({"pin": {"x": n, "y": -n}} if n % 45 == 44 else {})}
         for n, i in enumerate(ids[:90])]
# A hub with more neighbours than fit on one ring, a few links between them, and loners.
star = [[f"h{i}", sized[i]["id"], sized[0]["id"]] for i in range(1, 70)]
star += [[f"l{i}", sized[i]["id"], sized[i + 9]["id"]] for i in range(1, 75, 6)]
for algorithm in ["radial", "circular", "grid", "layeredDag", "random"]:
    arrange(f"{algorithm}, 90 nodes, 2 pinned", sized, star, algorithm)

# --- class precedence, palette, resolver --------------------------------------------------
# The fixture and the expectations are those of packages/core/test/conformance.test.ts.
TAXONOMY = {
    "ref": {"system": "aoe", "ontology_id": "account-taxonomy", "version": "v1.0.0"},
    "classes": [
        {"iri": "Account", "label": "Account", "labelProperty": "name"},
        {"iri": "CustomerAccount", "label": "Customer Account"},
        {"iri": "VendorAccount", "label": "Vendor Account"},
        {"iri": "TierOneCustomer", "label": "Tier One Customer"},
        {"iri": "HybridAccount", "label": "Hybrid Account"},
    ],
    "subClassEdges": [
        {"subClass": "CustomerAccount", "superClass": "Account", "confidence": 1.0},
        {"subClass": "VendorAccount", "superClass": "Account", "confidence": 1.0},
        {"subClass": "TierOneCustomer", "superClass": "CustomerAccount", "confidence": 0.72, "proposed": True},
        {"subClass": "HybridAccount", "superClass": "CustomerAccount", "confidence": 1.0},
        {"subClass": "HybridAccount", "superClass": "VendorAccount", "confidence": 1.0},
    ],
    "properties": [
        {"iri": "riskScore", "label": "Risk Score", "kind": "datatype", "domain": ["Account"], "range": ["number"], "nullable": True},
        {"iri": "transfersTo", "label": "Transfers To", "kind": "object", "domain": ["Account"], "range": ["Account"]},
    ],
}
GOLDEN_SPEC = {
    "specVersion": "1.0",
    "id": "golden-account-spec",
    "label": "Golden Account Spec",
    "ontologyRef": {"system": "aoe", "ontology_id": "account-taxonomy", "version": "v1.0.0"},
    "palette": {"mode": "treeColors", "theme": "dark", "seed": 7},
    "styles": {
        "classes": {
            "Account": {"shape": "circle", "icon": "bank", "size": 12},
            "CustomerAccount": {"color": "#4e79a7", "shape": "square"},
            "VendorAccount": {"color": "#f28e2b", "shape": "diamond"},
        },
        "relationships": {"transfersTo": {"color": "#80cbc4", "width": 2.5, "lineStyle": "solid"}},
        "rules": [{
            "id": "high-risk-modulate", "label": "High Risk Modulation", "scope": "node", "class": "Account", "priority": 10,
            "when": {"property": "riskScore", "op": ">=", "value": 0.8, "missing": {"policy": "notEvaluated"}},
            "apply": {"mode": "modulate", "modulate": {"mix": "semantic.bad", "amount": 0.5}, "borderColor": "semantic.bad"},
        }],
    },
    "layout": {"algorithm": "forceAtlas2", "seed": 7},
}
A = "urn:cgv:Account:tenant=acme:id="
GOLDEN_VIEW = {
    "nodes": [
        {"id": A + "A1", "label": "A1 fallback", "class": "TierOneCustomer",
         "classes": ["Account", "CustomerAccount", "TierOneCustomer"], "identityKind": "canonical",
         "attributes": {"name": "Acme Corp", "riskScore": 0.92}, "attributeState": {"name": "present", "riskScore": "present"}},
        {"id": A + "A2", "label": "A2 Null Risk", "class": "VendorAccount", "classes": ["VendorAccount"],
         "identityKind": "canonical", "attributes": {"riskScore": None}, "attributeState": {"riskScore": "null"}},
        {"id": A + "A3", "label": "A3 Partial", "class": "CustomerAccount", "classes": ["CustomerAccount"],
         "identityKind": "canonical", "attributes": {}, "attributeState": {"riskScore": "partial"}},
        {"id": "urn:cgv:Unknown:id=U1", "label": "Unclassed Node", "class": "MysteryClass", "classes": ["MysteryClass"],
         "identityKind": "ephemeral", "attributes": {}},
        {"id": A + "H1", "label": "Hybrid Multi-Label", "classes": ["VendorAccount", "CustomerAccount"],
         "identityKind": "canonical", "attributes": {"name": "Hybrid Co", "riskScore": 0.1}},
    ],
    "edges": [
        {"id": "urn:cgv:edge:transfersTo:A1->A2", "source": A + "A1", "target": A + "A2", "property": "transfersTo", "label": "transfers"},
        {"id": "urn:cgv:edge:dangling", "source": A + "A1", "target": "urn:cgv:Account:missing", "property": "transfersTo"},
    ],
    "meta": {"seedless": False, "abstractionLevel": "instance"},
}
N = "/ok/nodes/"
GOLDEN_EXPECT = {
    N + A + "A1/resolvedClass": "TierOneCustomer",   # most specific asserted class
    N + A + "A1/shape": "square",                     # inherited from CustomerAccount
    N + A + "A1/icon": "bank",                        # inherited from Account
    N + A + "A1/size": 12,
    N + A + "A1/label": "Acme Corp",                  # Account.labelProperty
    N + A + "A1/isProposed": True,
    N + A + "A1/confidence": 0.72,
    N + A + "A1/opacity": 0.72,                       # proposed class drawn fainter
    N + A + "A1/borderColor": "#f87171",              # semantic.bad, dark theme
    N + A + "A1/status": "evaluated",
    N + A + "A2/resolvedClass": "VendorAccount",
    N + A + "A2/shape": "diamond",
    N + A + "A2/status": "not-evaluated",             # null value, policy notEvaluated
    N + A + "A3/status": "partial",                   # not loaded is not false
    N + A + "A3/opacity": 0.7,
    N + "urn:cgv:Unknown:id=U1/resolvedClass": None,
    N + "urn:cgv:Unknown:id=U1/status": "not-evaluated",
    N + A + "H1/resolvedClass": "CustomerAccount",    # tie between two classes: smaller IRI
    "/ok/diagnostics/ambiguousPrecedenceNodeCount": 1,
    "/ok/diagnostics/unknownClassNodeCount": 1,
    "/ok/edges/urn:cgv:edge:transfersTo:A1->A2/color": "#80cbc4",
    "/ok/edges/urn:cgv:edge:transfersTo:A1->A2/width": 2.5,
    "/ok/edges/urn:cgv:edge:dangling": None,          # dropped
    "/ok/theme": "dark",
}

def resolve(name, expect, spec=GOLDEN_SPEC, view=GOLDEN_VIEW, **options):
    cases.append({"name": f"resolve: {name}", "op": "resolveVisualState",
                  "input": {"spec": spec, "view": view, "ontology": TAXONOMY, **options}, "expect": expect})

resolve("conformance fixture, dark theme", GOLDEN_EXPECT)
resolve("same fixture, nodes and edges reversed (same answer as previous)", GOLDEN_EXPECT,
        view={**GOLDEN_VIEW, "nodes": GOLDEN_VIEW["nodes"][::-1], "edges": GOLDEN_VIEW["edges"][::-1]})
resolve("light theme with frozen positions",
        {"/ok/theme": "light", N + A + "A1/borderColor": "#dc2626", N + A + "A1/x": 12.5, N + A + "A1/y": -3,
         N + A + "A2/x": 0, N + A + "A2/y": 0},
        theme="light", frozenPositions={A + "A1": {"x": 12.5, "y": -3}})
resolve("class summary level, grid layout, numeric caption",
        {"/ok/abstractionLevel": "classSummary", "/ok/nodes/c2/size": 18, "/ok/nodes/c1/label": "1e+21",
         "/ok/nodes/c2/label": "0.1", "/ok/nodes/c3/label": "42", "/ok/nodes/c1/x": 0, "/ok/nodes/c2/x": 100},
        spec={"specVersion": "1.0", "id": "summary", "ontologyRef": GOLDEN_SPEC["ontologyRef"],
              "styles": {"classes": {"Account": {"labelAttribute": "count"}}}, "layout": {"algorithm": "grid"}},
        view={"nodes": [{"id": "c2", "label": "B", "class": "Account", "attributes": {"count": 0.1}},
                        {"id": "c1", "label": "A", "class": "Account", "attributes": {"count": 1e21}},
                        {"id": "c3", "label": "C", "class": "Account", "attributes": {"count": 42.0}}],
              "edges": [], "meta": {"abstractionLevel": "classSummary"}})
# Icons (CGV-FR-11). The spec's come first, also from a superclass; then the class's own name; then a superclass's.
def icon_class(iri, label=None):
    return {"iri": iri, **({"label": label} if label else {})}
ICON_ONTOLOGY = {
    "ref": TAXONOMY["ref"],
    "classes": [icon_class("urn:x#Party"), icon_class("urn:x#Company"), icon_class("urn:x#C7", "Kunde"),
                icon_class("urn:x#SupportTicket"), icon_class("urn:x#TicketStatus", "Ticket status"),
                icon_class("urn:x#Vessel"), icon_class("urn:x#Tanker"), icon_class("urn:x#Barge")],
    "subClassEdges": [{"subClass": "urn:x#Company", "superClass": "urn:x#Party"},
                      {"subClass": "urn:x#C7", "superClass": "urn:x#Party"},
                      {"subClass": "urn:x#Tanker", "superClass": "urn:x#Vessel"},
                      {"subClass": "urn:x#Barge", "superClass": "urn:x#Tanker"}],
    # What a class has does not say what it is (CGV-CC-8).
    "properties": [{"iri": "urn:x#email", "label": "Email", "kind": "datatype", "domain": ["urn:x#TicketStatus"], "range": []}],
}
ICON_VIEW = {"nodes": [{"id": c["iri"][6:], "label": c["iri"][6:], "class": c["iri"], "attributes": {"urn:x#email": "bank"}}
                       for c in ICON_ONTOLOGY["classes"]] + [{"id": "Stray", "label": "Bank", "class": "urn:x#Bank"}],
             "edges": []}
def icon_spec(classes, rules=()):
    return {"specVersion": "1.0", "id": "icons", "ontologyRef": TAXONOMY["ref"],
            "styles": {"classes": classes, "rules": list(rules)}, "layout": {"algorithm": "grid"}}
def icons_are(**icons):
    return {f"/ok/nodes/{node}/icon": icon for node, icon in icons.items()}
resolve("icons by the names of the classes",
        icons_are(Party="user", Company="building", C7="user", SupportTicket="ticket", TicketStatus=None, Vessel="ship",
                  Tanker="ship", Barge="ship", Stray=None),
        spec=icon_spec({}), view=ICON_VIEW, ontology=ICON_ONTOLOGY)
resolve("icons from a spec win over the automatic ones, also from a superclass",
        icons_are(Party="globe", Company="globe", C7="bank", Vessel=None, Tanker=None, Barge="truck", SupportTicket=None,
                  TicketStatus="warning")
        | {"/ok/legend/classes/0/icon": "truck", "/ok/legend/rules/0/icon": "warning", "/ok/legend/rules/1/icon": None},
        spec=icon_spec({"urn:x#Party": {"icon": "globe"}, "urn:x#C7": {"icon": "bank"}, "urn:x#Vessel": {"icon": "none"},
                        "urn:x#Barge": {"icon": "truck"}, "urn:x#Company": {"icon": ""}},
                       [{"id": "plain", "label": "Plain", "scope": "node", "class": "urn:x#SupportTicket",
                         "when": {"property": "urn:x#email", "op": "=", "value": "bank"}, "apply": {"icon": "none"}},
                        {"id": "marked", "label": "Marked", "scope": "node", "class": "urn:x#TicketStatus",
                         "when": {"property": "urn:x#email", "op": "=", "value": "bank"}, "apply": {"icon": "warning"}}]),
        view=ICON_VIEW, ontology=ICON_ONTOLOGY)
resolve("unknown theme is an error", {"/error": "unknown theme \"sepia\""}, theme="sepia")

# The legend: what is on screen, with each class's and relationship's look before any rule.
resolve("legend of the conformance fixture",
        {"/ok/legend/classes/0/class": "CustomerAccount", "/ok/legend/classes/0/count": 2,
         "/ok/legend/classes/0/color": "#4e79a7", "/ok/legend/classes/0/shape": "square",
         "/ok/legend/classes/1/class": "TierOneCustomer", "/ok/legend/classes/1/isProposed": True,
         "/ok/legend/classes/1/opacity": 0.72, "/ok/legend/classes/2/class": "VendorAccount",
         "/ok/legend/unknownClass/count": 1, "/ok/legend/unknownClass/classes": ["MysteryClass"],
         "/ok/legend/noClass/count": 0, "/ok/legend/relationships/0/property": "transfersTo",
         "/ok/legend/relationships/0/width": 2.5, "/ok/legend/rules/0/id": "high-risk-modulate",
         "/ok/legend/rules/0/count": 1},
        theme="light")
LEGEND_SPEC = copy.deepcopy(GOLDEN_SPEC)
LEGEND_SPEC["id"] = "legend"
LEGEND_SPEC["styles"]["rules"] = [
    {"id": "hide-unscored", "label": "Scored accounts", "scope": "node", "class": "Account",
     "when": {"property": "riskScore", "op": ">=", "value": 0, "missing": {"policy": "hide"}},
     "apply": {"borderColor": "#000000"}},
    {"id": "large-transfer", "label": "Large transfer", "scope": "edge", "class": "transfersTo",
     "when": {"property": "amount", "op": ">", "value": 1000}, "apply": {"color": "#ff0000", "width": 4}},
    {"id": "never", "label": "Never true", "scope": "node",
     "when": {"property": "riskScore", "op": ">", "value": 99}, "apply": {"color": "#00ff00"}},
]
resolve("legend counts hidden nodes and edges, unclassed nodes, edges without a property, and only rules that applied",
        {"/ok/legend/classes/0/class": "CustomerAccount", "/ok/legend/classes/0/count": 1,
         "/ok/legend/classes/0/hiddenCount": 1, "/ok/legend/classes/1": None,
         "/ok/legend/noClass/count": 1, "/ok/legend/unknownClass/count": 1,
         "/ok/legend/unknownClass/classes": ["Mystery"],
         "/ok/legend/relationships/0/property": None, "/ok/legend/relationships/0/count": 1,
         "/ok/legend/relationships/1/property": "transfersTo", "/ok/legend/relationships/1/count": 1,
         "/ok/legend/relationships/1/hiddenCount": 1, "/ok/legend/relationships/1/color": "#80cbc4",
         "/ok/legend/rules/0/id": "hide-unscored", "/ok/legend/rules/0/count": 1, "/ok/legend/rules/0/color": None,
         "/ok/legend/rules/1/id": "large-transfer", "/ok/legend/rules/1/count": 1,
         "/ok/legend/rules/1/color": "#ff0000", "/ok/legend/rules/1/scope": "edge", "/ok/legend/rules/2": None,
         "/ok/nodes/n2/hidden": True, "/ok/edges/e2/hidden": True},
        spec=LEGEND_SPEC,
        view={"nodes": [{"id": "n1", "label": "Scored", "class": "CustomerAccount", "attributes": {"riskScore": 0.9}},
                        {"id": "n2", "label": "Unscored", "class": "CustomerAccount", "attributes": {}},
                        {"id": "n3", "label": "No class"},
                        {"id": "n4", "label": "Unknown class", "class": "Mystery"}],
              "edges": [{"id": "e1", "source": "n1", "target": "n3", "property": "transfersTo", "attributes": {"amount": 5000}},
                        {"id": "e2", "source": "n1", "target": "n2", "property": "transfersTo", "attributes": {"amount": 10}},
                        {"id": "e3", "source": "n3", "target": "n4"}]})

resolve("legend does not count the node of a class among its instances, shown or hidden",
        {"/ok/legend/classes/0/class": "Account", "/ok/legend/classes/0/count": 0,
         "/ok/legend/classes/0/hiddenCount": 0, "/ok/legend/classes/0/hasClassNode": True,
         "/ok/legend/classes/1/class": "CustomerAccount", "/ok/legend/classes/1/count": 1,
         "/ok/legend/classes/1/hiddenCount": 1, "/ok/legend/classes/1/hasClassNode": True,
         "/ok/legend/classes/2/class": "VendorAccount", "/ok/legend/classes/2/count": 1,
         "/ok/legend/classes/2/hasClassNode": None},
        spec=LEGEND_SPEC,
        view={"nodes": [{"id": "Account", "label": "Account", "class": "Account", "attributes": {"riskScore": 0}},
                        {"id": "CustomerAccount", "label": "Customer account", "class": "CustomerAccount"},
                        {"id": "n1", "label": "Scored", "class": "CustomerAccount", "attributes": {"riskScore": 0.9}},
                        {"id": "n2", "label": "Unscored", "class": "CustomerAccount", "attributes": {}},
                        {"id": "n3", "label": "Vendor", "class": "VendorAccount", "attributes": {"riskScore": 0.1}}],
              "edges": []})

# What a rule may do to a colour, and to a missing value, it does to an edge as to a node.
resolve("an edge rule mixes colours and marks what it could not judge",
        {"/ok/edges/big/color": "#808000", "/ok/edges/big/status": "evaluated",
         "/ok/edges/small/color": "#00ff00", "/ok/edges/small/status": "evaluated",
         "/ok/edges/unsaid/color": "#00ff00", "/ok/edges/unsaid/status": "not-evaluated",
         "/ok/diagnostics/missingPolicyAffectedCount": 1,
         "/ok/legend/rules/0/count": 1, "/ok/legend/rules/0/color": "#ff0000", "/ok/legend/rules/0/scope": "edge"},
        spec={"specVersion": "1.0", "id": "edges", "ontologyRef": GOLDEN_SPEC["ontologyRef"], "styles": {
            "relationships": {"transfersTo": {"color": "#00ff00"}},
            "rules": [{"id": "large", "label": "Large", "scope": "edge", "class": "transfersTo",
                       "when": {"property": "amount", "op": ">", "value": 1000, "missing": {"policy": "notEvaluated"}},
                       "apply": {"mode": "modulate", "modulate": {"mix": "#ff0000", "amount": 0.5}}}]}},
        view={"nodes": [{"id": "n1", "label": "A", "class": "Account"}, {"id": "n2", "label": "B", "class": "Account"}],
              "edges": [{"id": id_, "source": "n1", "target": "n2", "property": "transfersTo", "attributes": attributes}
                        for id_, attributes in (("big", {"amount": 5000}), ("small", {"amount": 10}), ("unsaid", {}))]})

# `#f00` is the same colour as `#ff0000` wherever it is written, and a default can be a semantic role.
SHORT_COLOURS = {
    "specVersion": "1.0", "id": "short", "ontologyRef": GOLDEN_SPEC["ontologyRef"],
    "palette": {"semantic": {"own": "#00f", "bad": "#f00"}},
    "styles": {"classes": {"Account": {"color": "#0f0", "borderColor": "semantic.own"}},
               "relationships": {"transfersTo": {"color": "#0F0"}},
               "defaults": {"nodeColor": "semantic.own", "edgeColor": "semantic.bad", "unknownClassColor": "#123"},
               "rules": [{"id": id_, "label": "Mixed", "scope": scope, "when": {"property": "p", "op": "=", "value": 1},
                          "apply": {"mode": "modulate", "modulate": {"mix": mix, "amount": 0.5}}}
                         for id_, scope, mix in (("a", "node", "#f00"), ("b", "edge", "semantic.bad"))]},
}
SHORT_VIEW = {
    "nodes": [{"id": "n1", "label": "Plain", "class": "Account"},
              {"id": "n2", "label": "Mixed", "class": "Account", "attributes": {"p": 1}},
              {"id": "n3", "label": "Unknown", "class": "Mystery"}],
    "edges": [{"id": "e1", "source": "n1", "target": "n2", "property": "transfersTo", "attributes": {"p": 1}},
              {"id": "e2", "source": "n1", "target": "n3"}]}
resolve("short colours, and defaults that are semantic roles",
        {"/ok/nodes/n1/color": "#00ff00", "/ok/nodes/n1/borderColor": "#0000ff", "/ok/nodes/n2/color": "#808000",
         "/ok/nodes/n3/color": "#112233", "/ok/edges/e1/color": "#808000", "/ok/edges/e2/color": "#ff0000",
         "/ok/legend/rules/0/color": "#ff0000", "/ok/legend/rules/1/color": "#ff0000",
         "/ok/legend/unknownClass/color": "#112233", "/ok/legend/relationships/1/color": "#00FF00"},
        spec=SHORT_COLOURS, view=SHORT_VIEW)

# A value that is not loaded and one that is missing: whichever rule comes last, the status is partial.
def unjudged(id_, property_, **missing):
    return [{"id": f"{scope}-{id_}", "label": id_, "scope": scope, "apply": {"color": "#ff0000"},
             "when": {"property": property_, "op": ">", "value": 1, **missing}} for scope in ("node", "edge")]

UNJUDGED = {"attributes": {"tier": None}, "attributeState": {"riskScore": "partial", "tier": "null"}}
resolve("a value that is not loaded outranks a missing one, on an edge as on a node",
        {"/ok/nodes/n1/status": "partial", "/ok/edges/e1/status": "partial", "/ok/edges/e1/opacity": 0.65,
         "/ok/diagnostics/missingPolicyAffectedCount": 3, "/ok/diagnostics/partialAttributeNodeCount": 1},   # n1, n2 and e1 have no tier
        spec={"specVersion": "1.0", "id": "unjudged", "ontologyRef": GOLDEN_SPEC["ontologyRef"], "styles": {
            "rules": unjudged("1-risk", "riskScore") + unjudged("2-tier", "tier", missing={"policy": "notEvaluated"})}},
        view={"nodes": [{"id": "n1", "label": "A", "class": "Account", **UNJUDGED}, {"id": "n2", "label": "B"}],
              "edges": [{"id": "e1", "source": "n1", "target": "n2", "property": "transfersTo", **UNJUDGED}]})

# A value that a policy withholds: a rule that hides what has none, and one that asks whether there is one.
MASKED = {"attributes": {"tier": 5}, "attributeState": {"riskScore": "masked", "tier": "masked"}}
ASKED = [{**each, "id": each["id"] + "-set", "when": {"property": "tier", "op": "notNull"}} for each in unjudged("3", "tier")]
resolve("no rule judges a masked value, on an edge as on a node",
        {"/ok/nodes/n1/status": "not-evaluated", "/ok/nodes/n1/hidden": False, "/ok/nodes/n1/label": "A", "/ok/nodes/n1/opacity": 1.0,
         "/ok/edges/e1/status": "not-evaluated", "/ok/edges/e1/hidden": False,
         "/ok/diagnostics/missingPolicyAffectedCount": 0, "/ok/diagnostics/partialAttributeNodeCount": 0},
        spec={"specVersion": "1.0", "id": "masked", "ontologyRef": GOLDEN_SPEC["ontologyRef"], "styles": {
            "classes": {"Account": {"labelAttribute": "tier"}},
            "rules": unjudged("1-risk", "riskScore", missing={"policy": "hide"}) + unjudged("2-tier", "tier") + ASKED}},
        view={"nodes": [{"id": "n1", "label": "A", "class": "Account", **MASKED}, {"id": "n2", "label": "B", "attributes": {"riskScore": 0, "tier": 0}}],
              "edges": [{"id": "e1", "source": "n1", "target": "n2", "property": "transfersTo", **MASKED}]})

# Size by degree: n1 has two edges, n2 and n3 one each, and n4 none. n2's own class size is
# scaled like the default is, and n1 stops at `max`.
cases.append({"name": "resolve: nodes sized by degree, in the Arango theme", "op": "resolveVisualState",
              "input": {"spec": {"specVersion": "1.0", "id": "degree", "label": "By degree", "ontologyRef": TAXONOMY["ref"],
                                 "palette": {"theme": "arango"}, "layout": {"algorithm": "grid"},
                                 "styles": {"classes": {"VendorAccount": {"size": 20}},
                                            "defaults": {"nodeSize": 10, "nodeSizeByDegree": {"factor": 0.5, "max": 1.6}}}},
                        "ontology": TAXONOMY,
                        "view": {"nodes": [{"id": "n1", "label": "Hub", "class": "Account"},
                                           {"id": "n2", "label": "Vendor", "class": "VendorAccount"},
                                           {"id": "n3", "label": "Unclassed"},
                                           {"id": "n4", "label": "Alone", "class": "Account"}],
                                 "edges": [{"id": "e1", "source": "n1", "target": "n2"},
                                           {"id": "e2", "source": "n3", "target": "n1"},
                                           {"id": "e3", "source": "n4", "target": "not-in-view"}]}},
              "expect": {"/ok/theme": "arango", "/ok/nodes/n1/size": 16, "/ok/nodes/n2/size": 30,
                         "/ok/nodes/n3/size": 15, "/ok/nodes/n4/size": 10, "/ok/nodes/n3/color": "#90a1b9"}})

# The same answer as columns. Canonical order of the fixture's nodes is A1, A2, A3, H1, U1,
# which is input positions 0, 1, 2, 4, 3.
cases.append({"name": "columns: conformance fixture", "op": "resolveColumns",
              "input": {"spec": GOLDEN_SPEC, "view": GOLDEN_VIEW, "ontology": TAXONOMY},
              "expect": {"/ok/nodeOrder": [0, 1, 2, 4, 3], "/ok/edgeOrder": [0], "/ok/droppedEdges": 1,
                         "/ok/nodes/size": [12, 12, 12, 12, 10], "/ok/nodes/opacity": [0.72, 1, 0.7, 1, 1],
                         "/ok/nodes/hidden": [0, 0, 0, 0, 0], "/ok/nodes/isProposed": [1, 0, 0, 0, 0],
                         "/ok/nodes/icon/4": -1, "/ok/nodes/resolvedClass/4": -1,   # the unclassed node
                         "/ok/nodes/hoverInfo": None,                                 # nothing to show, so left out
                         "/ok/edges/width": [2.5], "/ok/edges/hidden": [0]}})
cases.append({"name": "columns: frozen positions and hover information", "op": "resolveColumns",
              "input": {"spec": {**GOLDEN_SPEC, "styles": {**GOLDEN_SPEC["styles"], "classes": {
                            **GOLDEN_SPEC["styles"]["classes"], "Account": {"hoverInfoAttributes": ["name", "riskScore"]}}}},
                        "view": GOLDEN_VIEW, "ontology": TAXONOMY, "theme": "light",
                        "frozenPositions": {A + "A1": {"x": 12.5, "y": -3}}},
              "expect": {"/ok/theme": "light", "/ok/nodes/x": [12.5, 0, 0, 0, 0], "/ok/nodes/y": [-3, 0, 0, 0, 0],
                         "/ok/nodes/hoverInfo/0": [{"property": "name", "value": "Acme Corp"}, {"property": "riskScore", "value": 0.92}],
                         "/ok/nodes/hoverInfo/2": [], "/ok/nodes/hoverInfo/4": []}})
cases.append({"name": "hover information: in the order of the setting, each once, with what was not read in full marked", "op": "resolveColumns",
              "input": {"spec": {"specVersion": "1.0", "id": "hover", "label": "Hover", "ontologyRef": TAXONOMY["ref"], "styles": {"classes": {
                            "Account": {"hoverInfoAttributes": ["z", "tags", "a", "z", "empty", "said", "unread", "missing", "hidden"]}}}},
                        "view": {"nodes": [{"id": "n", "label": "N", "class": "Account",
                                            "attributes": {"a": 1, "z": False, "tags": ["x"], "empty": None, "said": "old", "hidden": "secret"},
                                            "attributeState": {"tags": "partial", "said": "null", "unread": "partial", "hidden": "masked"}}], "edges": []},
                        "ontology": TAXONOMY},
              "expect": {"/ok/nodes/hoverInfo/0": [{"property": "z", "value": False}, {"property": "tags", "value": ["x"], "state": "partial"},
                                                   {"property": "a", "value": 1}]}})
cases.append({"name": "session: repaint on a handle that is not open is an error", "op": "resolveGraph",
              "input": {"handle": 4000000000, "spec": GOLDEN_SPEC},
              "expect": {"/error": "no open graph with handle 4000000000"}})

cases.append({"name": "precedence: two unrelated classes, smaller IRI wins and is flagged", "op": "resolveEffectiveClass",
              "input": {"ontology": TAXONOMY, "assertedClasses": ["VendorAccount", "CustomerAccount"]},
              "expect": {"/ok/primaryClass": "CustomerAccount", "/ok/ambiguous": True, "/ok/chain": ["CustomerAccount", "Account"]}})
cases.append({"name": "precedence: proposed edge lowers confidence", "op": "resolveEffectiveClass",
              "input": {"ontology": TAXONOMY, "assertedClasses": ["Account", "TierOneCustomer"]},
              "expect": {"/ok/primaryClass": "TierOneCustomer", "/ok/minConfidence": 0.72, "/ok/isProposed": True,
                         "/ok/chain": ["TierOneCustomer", "CustomerAccount", "Account"]}})
cases.append({"name": "precedence: no known class", "op": "resolveEffectiveClass",
              "input": {"ontology": TAXONOMY, "assertedClasses": ["MysteryClass"]},
              "expect": {"/ok/primaryClass": None, "/ok/chain": []}})

def subclass(name, candidate, ancestor, expect, ontology=TAXONOMY):
    cases.append({"name": f"subclass: {name}", "op": "isSubclassOf",
                  "input": {"ontology": ontology, "candidateClass": candidate, "ancestorClass": ancestor},
                  "expect": {"/ok": expect}})

LOOP = {"ref": TAXONOMY["ref"], "classes": [{"iri": "A"}, {"iri": "B"}, {"iri": "C"}],
        "subClassEdges": [{"subClass": "A", "superClass": "B"}, {"subClass": "B", "superClass": "A"}], "properties": []}
subclass("a class is a subclass of itself", "HybridAccount", "HybridAccount", True)
subclass("two levels up", "TierOneCustomer", "Account", True)
subclass("through the second parent", "HybridAccount", "VendorAccount", True)
subclass("an ancestor is not a subclass of its descendant", "Account", "CustomerAccount", False)
subclass("siblings", "CustomerAccount", "VendorAccount", False)
subclass("a class the ontology does not know", "MysteryClass", "Account", False)
subclass("around a cycle", "A", "B", True, LOOP)
subclass("a cycle ends without an answer of true", "A", "C", False, LOOP)

for theme in ("dark", "light", "arango", "arangoDark"):
    cases.append({"name": f"palette: account taxonomy, {theme}", "op": "treeColorsPalette",
                  "input": {"ontology": TAXONOMY, "theme": theme},
                  "expect": {"/ok/Account/depth": 0, "/ok/Account/shape": "circle", "/ok/TierOneCustomer/depth": 2}})

# What a banner says about a result. Nothing said means the picture is whole.
def status(name, expect, meta=None, refused=None):
    cases.append({"name": f"status: {name}", "op": "graphStatus",
                  "input": {"meta": meta, "refused": refused}, "expect": expect})

REFUSED = {"code": "ADMISSION_REFUSED", "message": "This graph would pass the limit of 5000 nodes."}
status("a whole answer has nothing to tell", {"/ok/refused": False, "/ok/complete": True, "/ok/notices": []},
       {"abstractionLevel": "instance", "partial": False, "failedSources": [], "withheldSources": 0, "staleSources": []})
status("no meta at all", {"/ok/complete": True, "/ok/notices": []})
status("sources that gave no answer, each once",
       {"/ok/complete": False, "/ok/notices": [{"kind": "failed", "level": "warning", "sources": ["crm", "ledger"]}]},
       {"partial": True, "failedSources": ["crm", "ledger", "crm"]})
status("partial with no source named", {"/ok/notices": [{"kind": "failed", "level": "warning", "sources": []}]}, {"partial": True})
status("a failed source counts though partial is not set", {"/ok/notices/0/sources": ["crm"]}, {"failedSources": ["crm"]})
status("withheld says how many, never which",
       {"/ok/notices": [{"kind": "withheld", "level": "warning", "count": 2}]}, {"withheldSources": 2})
status("stale, with and without a date",
       {"/ok/notices": [{"kind": "stale", "level": "warning", "sources": [{"source": "crm", "asOf": "2026-11-30"}, {"source": "ledger"}]}]},
       {"staleSources": [{"source": "crm", "asOf": "2026-11-30"}, {"source": "ledger"}]})
status("cut short", {"/ok/notices": [{"kind": "truncated", "level": "info", "shown": 200, "total": 1204, "reason": "row limit"}]},
       {"truncated": {"shown": 200, "total": 1204, "reason": "row limit"}})
status("nothing was cut", {"/ok/complete": True}, {"truncated": {"shown": 200, "total": 200, "reason": "row limit"}})
status("the most serious first",
       {"/ok/refused": True, "/ok/notices/0/kind": "refused", "/ok/notices/1/kind": "failed", "/ok/notices/2/kind": "withheld",
        "/ok/notices/3/kind": "stale", "/ok/notices/4/kind": "truncated"},
       {"truncated": {"shown": 1, "total": 2}, "staleSources": [{"source": "crm"}], "withheldSources": 1, "partial": True,
        "refusal": {"code": "UNANSWERABLE", "message": "No source holds this."}})
status("one refusal told twice is one notice",
       {"/ok/notices": [{"kind": "refused", "level": "error", **REFUSED}]}, {"admissionRefusal": REFUSED}, REFUSED)
status("an arena's refusal on top of the result's own",
       {"/ok/notices/0/code": "ADMISSION_REFUSED", "/ok/notices/1/code": "UNANSWERABLE"},
       {"refusal": {"code": "UNANSWERABLE", "message": "No source holds this."}}, {**REFUSED, "nodes": 5001, "nodeLimit": 5000})

status("each field is read on its own, and what a bad one holds is not repeated",
       {"/ok/refused": True, "/ok/notices": [
           {"kind": "refused", "level": "error", "code": "", "message": "No source holds this."},
           {"kind": "unread", "level": "error", "fields": ["admissionRefusal", "withheldSources", "truncated"]},
           {"kind": "failed", "level": "warning", "sources": ["crm"]}]},
       {"refusal": {"message": "No source holds this."}, "admissionRefusal": {}, "failedSources": ["crm"], "withheldSources": "hr-salaries",
        "truncated": {"shown": 1, "total": "many"}})
status("cut short, and nobody knows of how many",
       {"/ok/complete": False, "/ok/notices": [{"kind": "truncated", "level": "info", "shown": 200, "reason": "row limit"}]},
       {"truncated": {"shown": 200, "total": None, "reason": "row limit"}})
status("a meta that is not an object", {"/ok/complete": False, "/ok/notices": [{"kind": "unread", "level": "error", "fields": ["meta"]}]}, "partial")

# What is known about one element.
DETAIL_ONTOLOGY = {"ref": TAXONOMY["ref"], "classes": [{"iri": "Account", "label": "Account"}, {"iri": "Bank"}],
                   "subClassEdges": [], "properties": [
                       {"iri": "name", "label": "Name", "domain": ["Account"]},
                       {"iri": "riskScore", "label": "Risk score", "domain": ["Account"]},
                       {"iri": "heldAt", "label": "Held at", "domain": ["Account"]}]}

def detail(name, expect, **element):
    cases.append({"name": f"detail: {name}", "op": "describeElement",
                  "input": {"ontology": DETAIL_ONTOLOGY, **element}, "expect": expect})

detail("the three states stay apart, the ontology's order first",
       {"/ok/kind": "node", "/ok/label": "Account 7", "/ok/classes": [{"iri": "Account", "label": "Account", "known": True}],
        "/ok/properties": [
            {"iri": "name", "label": "Name", "known": True, "state": "present", "value": "Account 7"},
            {"iri": "riskScore", "label": "Risk score", "known": True, "state": "partial"},
            {"iri": "branch", "label": "branch", "known": False, "state": "null"},
            {"iri": "limit", "label": "limit", "known": False, "state": "present", "value": 0}],
        "/ok/citations": [], "/ok/unreadCitations": 0},
       node={"id": "a7", "label": "Account 7", "class": "Account", "attributes": {"limit": 0, "branch": None, "name": "Account 7"},
             "attributeState": {"riskScore": "partial"}})
detail("a masked value is hidden, also if the host sends it",
       {"/ok/properties": [{"iri": "name", "label": "Name", "known": True, "state": "masked"},
                           {"iri": "riskScore", "label": "Risk score", "known": True, "state": "masked"}]},
       node={"id": "a7", "label": "7", "class": "Account", "attributes": {"riskScore": 0.9}, "attributeState": {"name": "masked", "riskScore": "masked"}})
detail("a node with nothing but an id", {"/ok/label": "a7", "/ok/classes": [], "/ok/properties": [], "/ok/ephemeral": True},
       node={"id": "a7", "label": "", "identityKind": "ephemeral"})
detail("classes the ontology does not know, or gives no label",
       {"/ok/classes": [{"iri": "Bank", "label": "Bank", "known": True}, {"iri": "Mystery", "label": "Mystery", "known": False}]},
       node={"id": "b", "label": "B", "classes": ["Bank", "Mystery", "Bank"]})
detail("citations in camel or snake case, once each",
       {"/ok/source": "crm", "/ok/unreadCitations": 0, "/ok/citations": [
           {"sourceId": "crm", "kind": "postgres", "sparql": "SELECT ?a", "nativeQuery": "SELECT id FROM account", "nativeLanguage": "SQL",
            "sourceObjects": ["account"], "asOf": "2026-11-30", "rowCount": 1, "copyOf": "ledger"}]},
       node={"id": "a", "label": "A", "provenance": {"source": "crm", "citations": [
           {"source_id": "crm", "kind": "postgres", "sparql": "SELECT ?a", "native_query": "SELECT id FROM account", "native_language": "SQL",
            "source_objects": ["account"], "as_of": "2026-11-30", "row_count": 1, "copy_of": "ledger", "resolution_events": []},
           {"sourceId": "crm", "kind": "postgres", "sparql": "SELECT ?a", "nativeQuery": "SELECT id FROM account", "nativeLanguage": "SQL",
            "sourceObjects": ["account"], "asOf": "2026-11-30", "rowCount": 1, "copyOf": "ledger"}]}})
detail("a withheld citation tells nothing else", {"/ok/citations": [{"withheld": True}, {"withheld": True}]},
       node={"id": "a", "label": "A", "provenance": {"citations": [
           {"source_id": "hr", "native_query": "FOR p IN salaries RETURN p", "withheld": True},
           {"source_id": "withheld", "kind": "withheld", "sparql": "", "row_count": 0}]}})
detail("citations that cannot be read are counted", {"/ok/citations": [{"sourceId": "crm"}], "/ok/unreadCitations": 2},
       node={"id": "a", "label": "A", "provenance": {"citations": [
           {"source_id": "crm", "native_query": ""}, {"query": "q"}, "crm"]}})
detail("one odd field does not lose the rest of a citation",
       {"/ok/unreadCitations": 0, "/ok/citations": [{"sourceId": "crm", "nativeQuery": "SELECT 1", "sourceObjects": ["account"]}]},
       node={"id": "a", "label": "A", "provenance": {"citations": [
           {"source_id": "crm", "sourceId": "crm", "native_query": "SELECT 1", "row_count": -1, "as_of": 20261130, "source_objects": "account"}]}})
detail("nothing beside a withheld citation gives its name away",
       {"/ok/source": None, "/ok/citations": [{"withheld": True}, {"sourceId": "mirror"}, {"sourceId": "backup", "copyOf": "mirror"}]},
       node={"id": "a", "label": "A", "provenance": {"source": "hr-salaries", "citations": [
           {"source_id": "hr-salaries", "native_query": "SELECT pay FROM salaries", "withheld": "yes"},
           {"source_id": "mirror", "copy_of": "hr-salaries"}, {"source_id": "backup", "copy_of": "mirror"}]}})
detail("provenance that is not what it should be is counted, not fatal", {"/ok/label": "A", "/ok/citations": [], "/ok/unreadCitations": 2},
       node={"id": "a", "label": "A", "provenance": {"source": {"name": "crm"}, "citations": "crm"}})
detail("citations that cannot be read may hold a withheld one", {"/ok/source": None, "/ok/unreadCitations": 1},
       node={"id": "a", "label": "A", "provenance": {"source": "hr-salaries", "citations": "hr-salaries, withheld"}})
detail("one citation without a list", {"/ok/source": None, "/ok/citations": [{"withheld": True}], "/ok/unreadCitations": 0},
       node={"id": "a", "label": "A", "provenance": {"source": "hr-salaries", "citations": {"source_id": "hr-salaries", "withheld": True}}})
detail("leaving out a copy's origin leaves no empty or double citation",
       {"/ok/citations": [{"withheld": True}, {"sourceId": "crm"}], "/ok/unreadCitations": 1},
       node={"id": "a", "label": "A", "provenance": {"citations": [
           {"withheld": True}, {"copy_of": "hr-salaries"}, {"source_id": "crm", "copy_of": "hr-salaries"}, {"source_id": "crm"}]}})
detail("the spelling that fits is read, and a state that is not text is passed over",
       {"/ok/citations": [{"sourceId": "crm", "rowCount": 3}], "/ok/properties/0/state": "null", "/ok/properties/0/iri": "name"},
       node={"id": "a", "label": "A", "attributes": {"name": None}, "attributeState": {"name": None},
             "provenance": {"citations": [{"sourceId": 5, "source_id": "crm", "rowCount": -1, "row_count": 3}]}})
DETAIL_ONTOLOGY["properties"].append({"iri": "number", "label": "Account number", "domain": ["Account"]})
BY_BANK, BY_NUMBER = {"sourceId": "bank", "sparql": "SELECT ?a ?n"}, {"sourceId": "bank", "sparql": "SELECT ?n ?name ?risk"}
TWO_QUERIES = [
    {**BY_BANK, "gave": {"properties": ["number"], "relationships": [{"property": "heldAt", "count": 1, "node": "b"}]}},
    {"sourceId": "bank", "nativeQuery": "FOR a IN accounts RETURN a", "nativeLanguage": "AQL", "shared": True},
    {**BY_NUMBER, "gave": {"properties": ["number", "riskScore", "name", "urn:x#more"]}}]
detail("each of two queries says what it gave, and by which key they are joined",
       {"/ok/joinedOn": [{"iri": "number", "label": "Account number"}], "/ok/citations": [
           {**BY_BANK, "step": 1, "relationships": [{"iri": "heldAt", "label": "Held at", "count": 1, "node": "b"}]},
           TWO_QUERIES[1],
           {**BY_NUMBER, "step": 2, "properties": [{"iri": "name", "label": "Name"}, {"iri": "riskScore", "label": "Risk score"}, {"iri": "urn:x#more", "label": "more"}]}]},
       node={"id": "a", "label": "A", "locator": {"classIri": "Account", "keys": {"number": 7}}, "provenance": {"citations": TWO_QUERIES}})
detail("a query that gave only the key says so, and one query is joined with nothing",
       {"/ok/joinedOn": None, "/ok/citations/0/properties": [{"iri": "number", "label": "Account number"}]},
       node={"id": "a", "label": "A", "locator": {"classIri": "Account", "keys": {"number": 7}},
             "provenance": {"citations": [{**BY_BANK, "gave": {"properties": ["number"]}}]}})
detail("the same query twice is one, with what either gave", {"/ok/joinedOn": None, "/ok/citations": [
           {**BY_BANK, "properties": [{"iri": "name", "label": "Name"}, {"iri": "riskScore", "label": "Risk score"}],
            "relationships": [{"iri": "heldAt", "label": "Held at", "incoming": True, "count": 3}]}]},
       node={"id": "a", "label": "A", "provenance": {"citations": [
           {**BY_BANK, "gave": {"properties": ["riskScore"]}},
           {**BY_BANK, "gave": {"properties": ["name"], "relationships": [{"property": "heldAt", "incoming": True, "count": 3}]}}]}})
detail("queries that did not all give the key are not joined on it",
       {"/ok/joinedOn": None, "/ok/citations/0/step": 1, "/ok/citations/1/step": 2, "/ok/citations/1/properties": None},
       node={"id": "a", "label": "A", "locator": {"classIri": "Account", "keys": {"number": 7}}, "provenance": {"citations": [
           TWO_QUERIES[2], {**BY_BANK, "gave": {"relationships": [{"property": "heldAt", "incoming": True, "count": 3}]}}]}})

def links(*found):
    return [{**BY_BANK, "gave": {"relationships": [{"property": "heldAt", **each}]}} for each in found]

detail("the same query twice names no node if it found two, and counts no fewer than either",
       {"/ok/citations": [{**BY_BANK, "relationships": [{"iri": "heldAt", "label": "Held at", "count": 2}]}]},
       node={"id": "a", "label": "A", "provenance": {"citations": links({"count": 1, "node": "b"}, {"count": 1, "node": "c"}, {"count": 1, "node": "b"})}})
detail("the same query twice with many links the second time",
       {"/ok/citations": [{**BY_BANK, "relationships": [{"iri": "heldAt", "label": "Held at", "count": 500}]}]},
       node={"id": "a", "label": "A", "provenance": {"citations": links({"count": 1, "node": "b"}, {"count": 500})}})
detail("queries that are only known as the store ran them are numbered too",
       {"/ok/joinedOn": None, "/ok/citations/0/step": 1, "/ok/citations/1/step": 2, "/ok/citations/2/step": None},
       node={"id": "a", "label": "A", "locator": {"classIri": "Account", "keys": {"number": 7}}, "provenance": {"citations": [
           {"sourceId": "crm", "nativeQuery": "SELECT 1"}, {"sourceId": "risk", "nativeQuery": "SELECT 2"}, {"sourceId": "notes"}]}})
detail("what a withheld query gave is not told, nor what cannot be read", {"/ok/citations": [{"withheld": True}, BY_BANK]},
       node={"id": "a", "label": "A", "provenance": {"citations": [
           {**BY_NUMBER, "withheld": True, "gave": {"properties": ["name"]}}, {**BY_BANK, "gave": {"properties": 7, "relationships": [{"count": 2}, 3]}}]}})
detail("provenance as text", {"/ok/unreadCitations": 1}, node={"id": "a", "label": "A", "provenance": "crm"})
cases.append({"name": "detail: a label that is not text is passed over", "op": "describeElement",
              "input": {"ontology": {"ref": TAXONOMY["ref"], "classes": [{"iri": "Account", "label": {"en": "Account"}}]},
                        "node": {"id": "a", "label": "A", "class": "Account"}},
              "expect": {"/ok/classes": [{"iri": "Account", "label": "Account", "known": True}]}})
detail("an edge is named by its property",
       {"/ok/kind": "edge", "/ok/label": "Held at", "/ok/sourceId": "a", "/ok/targetId": "b", "/ok/synthetic": True,
        "/ok/citations/0/nativeQuery": "FOR e IN held_at RETURN e"},
       edge={"id": "e", "source": "a", "target": "b", "property": "heldAt", "synthetic": True,
             "provenance": {"citations": [{"nativeQuery": "FOR e IN held_at RETURN e", "nativeLanguage": "AQL"}]}})
detail("an edge with no label or property", {"/ok/label": None, "/ok/property": None, "/ok/synthetic": False},
       edge={"id": "e", "source": "a", "target": "b"})
detail("neither a node nor an edge", {"/error": "describeElement takes a node or an edge"})

# A query as a reader sees it.
ASKED = """# Bank: Party ID
SELECT ?bank ?partyId WHERE {
  ?bank a <https://example.org/bank#Bank> .
  OPTIONAL { ?bank <https://example.org/bank#partyId> ?partyId . }
  FILTER(?partyId != "3"^^<http://www.w3.org/2001/XMLSchema#string>)
} LIMIT 101"""


def shown_query(name, text, expect, **options):
    cases.append({"name": f"query text: {name}", "op": "describeSparql", "input": {"text": text, **options},
                  "expect": expect})


shown_query("its IRIs go behind prefixes, below its comments",
            ASKED, {"/ok/text": """# Bank: Party ID
PREFIX bank: <https://example.org/bank#>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
SELECT ?bank ?partyId WHERE {
  ?bank a bank:Bank .
  OPTIONAL { ?bank bank:partyId ?partyId . }
  FILTER(?partyId != "3"^^xsd:string)
} LIMIT 101""", "/ok/parts/0": {"text": "# Bank: Party ID", "kind": "comment"}}, shorten=True)
shown_query("as it was written, with its parts", ASKED, {"/ok/text": ASKED})
shown_query("a prefix of its own is used, and none is taken twice",
            "PREFIX b: <https://example.org/bank#> PREFIX shop: <https://example.org/> "
            "SELECT * { ?a <https://example.org/bank#p> <https://example.org/shop#c>, <https://example.org/a.b> }",
            {"/ok/text": "PREFIX shop2: <https://example.org/shop#>\n"
                         "PREFIX b: <https://example.org/bank#> PREFIX shop: <https://example.org/> "
                         "SELECT * { ?a b:p shop2:c, <https://example.org/a.b> }"}, shorten=True)
shown_query("a prefix that it uses without declaring it is not given to another namespace",
            "SELECT * { ?a schema:name ?n ; <http://schema.org/url> ?m }",
            {"/ok/text": "PREFIX schema2: <http://schema.org/>\n"
                         "SELECT * { ?a schema:name ?n ; schema2:url ?m }"}, shorten=True)
shown_query("of a prefix that it declares twice the last one counts",
            "PREFIX a: <http://x.org/> PREFIX a: <http://y.org/> SELECT * { ?s <http://y.org/p> <http://x.org/o> }",
            {"/ok/text": "PREFIX x: <http://x.org/>\n"
                         "PREFIX a: <http://x.org/> PREFIX a: <http://y.org/> SELECT * { ?s a:p x:o }"}, shorten=True)
shown_query("one without an end is marked as far as it can be read",
            'SELECT ?a { ?a <https://example.org/p> "x', {"/ok/text": 'SELECT ?a { ?a <https://example.org/p> "x',
                                                          "/ok/parts/0": {"text": "SELECT", "kind": "keyword"}},
            shorten=True)



def type_links(name, nodes, *expected):
    of = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type"
    links = [{"id": f"urn:cgv:edge:{quote(of, safe='')}:{source}->{KINDS + target}", "source": source,
              "target": KINDS + target, "property": of, "label": "Type"} for source, target in expected]
    cases.append({"name": f"type links: {name}", "op": "typeLinks", "expect": {"/ok/edges": links}, "input": {
        "ontology": {"ref": ICON_ONTOLOGY["ref"], "classes": [{"iri": KINDS + each, "label": each} for each in ("Account", "Savings", "Joint")],
                     "subClassEdges": [{"subClass": KINDS + "Savings", "superClass": KINDS + "Account", "confidence": 1.0}]},
        "nodes": nodes}})


KINDS = "https://example.org/kinds#"
type_links("an instance links to its class, and one that says more than one to the most specific",
           [{"id": "a1", "class": KINDS + "Account"}, {"id": "a2", "classes": [KINDS + "Account", KINDS + "Savings"]}],
           ("a1", "Account"), ("a2", "Savings"))
type_links("one of several classes links to each",
           [{"id": "a1", "classes": [KINDS + "Savings", KINDS + "Joint"]}], ("a1", "Joint"), ("a1", "Savings"))
type_links("a class has none to itself, and nothing links to a class that the ontology lacks",
           [{"id": KINDS + "Account", "class": KINDS + "Account"}, {"id": "x", "class": KINDS + "Else"}, {"id": "y"}])

# From SPARQL rows to a graph. Account-taxonomy layouts #4 (every account in `accounts`, its kind in a field) and
# #5 (a collection for each kind), as arango-sparql-py answers the same query on each.
BANK = "https://example.org/bank#"
RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type"


def bank_class(name, keys=(), **fields):
    return {"iri": BANK + name, "label": name, "keyFields": [BANK + key for key in keys], **fields}


def bank_property(name, kind, domain, range_="http://www.w3.org/2001/XMLSchema#string"):
    return {"iri": BANK + name, "label": name, "kind": kind, "domain": [BANK + domain], "range": [range_]}


BANK_ONTOLOGY = {
    "ref": {"system": "external", "ontology_id": "bank", "version": "1"},
    "classes": [bank_class("Account", ["accountId"], labelProperty=BANK + "name"), bank_class("CheckingAccount"),
                bank_class("SavingsAccount"), bank_class("Customer", ["customerId"]), bank_class("Branch"),
                bank_class("Desk", ["_key"]), bank_class("Party"), bank_class("Company", ["vat", "country"], labelProperty=BANK + "trade")],
    "subClassEdges": [{"subClass": BANK + kind, "superClass": BANK + "Account", "confidence": 1.0}
                      for kind in ("CheckingAccount", "SavingsAccount")]
    + [{"subClass": BANK + "Company", "superClass": BANK + "Party", "confidence": 1.0}],
    "properties": [bank_property("accountId", "datatype", "Account"), bank_property("name", "datatype", "Account"),
                   bank_property("limit", "datatype", "Account", "http://www.w3.org/2001/XMLSchema#decimal"),
                   bank_property("customerId", "datatype", "Customer"), bank_property("country", "datatype", "Company"),
                   bank_property("vat", "datatype", "Company", "http://www.w3.org/2001/XMLSchema#integer"), bank_property("fullName", "datatype", "Customer"),
                   bank_property("hasCustomer", "object", "Account", BANK + "Customer")],
}


def term(text):
    if text.startswith("?"):
        return {"var": text[1:]}
    if text.startswith('"'):
        return {"literal": text.strip('"')}
    return {"iri": RDF_TYPE if text == "a" else text if ":" in text else BANK + text}


def pattern(triple, kind=None, when=None):
    subject, predicate, obj = triple.split(" ")
    return {"subject": term(subject), "predicate": term(predicate), "object": term(obj),
            **({"kind": kind} if kind else {}), **({"when": when} if when else {})}


def projected(name, expect, bindings, patterns, result=None, ontology=BANK_ONTOLOGY, widened=True, **fields):
    shape = None if patterns is None else {"patterns": patterns, "widened": widened}
    cases.append({"name": f"project: {name}", "op": "projectSparqlResult",
                  "input": {"ontology": ontology, "result": {"bindings": bindings, "graph": shape, **(result or {})}, **fields},
                  "expect": expect})


def account_patterns(var, kind):
    return [pattern(f"?{var} a {kind}", "type", [[var]]), pattern(f"?{var} accountId ?accountId", "property", [[var]]),
            pattern(f"?{var} name ?name", "property", [[var]]), pattern(f"?{var} hasCustomer ?customer", "relationship", [[var]])]


ACCOUNTS = [*account_patterns("checking", "CheckingAccount"), *account_patterns("savings", "SavingsAccount"),
            pattern("?customer a Customer", "type"), pattern("?customer customerId ?customerId", "property"),
            pattern("?customer fullName ?fullName", "property")]


def account_rows(checking, savings, customer):
    held = {"customer": f"{customer}/C-1", "customerId": "C-1", "fullName": "Ada Lovelace"}
    return [{**held, "accountId": "A-100", "name": "Household", "checking": f"{checking}/A-100", "savings": None},
            {**held, "accountId": "A-200", "name": "Rainy day", "checking": None, "savings": f"{savings}/A-200"}]


def bank_id(cls, key, value):
    return "urn:cgv:" + "".join(c if c.isalnum() or c in "-._~" else f"%{ord(c):02X}" for c in BANK + cls) + ":" \
        + "".join(c if c.isalnum() or c in "-._~" else f"%{ord(c):02X}" for c in BANK + key) + "=" + value


ONE_PICTURE = {
    "/ok/nodes/0/id": bank_id("Account", "accountId", "A-100"), "/ok/nodes/0/class": BANK + "CheckingAccount",
    "/ok/nodes/0/label": "Household", "/ok/nodes/0/attributeState": {BANK + "limit": "partial"},
    "/ok/nodes/0/locator": {"classIri": BANK + "CheckingAccount", "keys": {BANK + "accountId": "A-100"}},
    "/ok/nodes/1/class": BANK + "SavingsAccount", "/ok/nodes/2/label": "C-1", "/ok/nodes/3": None,
    "/ok/edges/0/source": bank_id("Account", "accountId", "A-100"), "/ok/edges/0/target": bank_id("Customer", "customerId", "C-1"),
    "/ok/edges/0/label": "hasCustomer", "/ok/edges/1/source": bank_id("Account", "accountId", "A-200"), "/ok/edges/2": None,
    "/ok/meta": {"abstractionLevel": "instance", "seedless": True},
    "/ok/report": {"rows": 2, "unidentified": [], "ambiguous": [], "unreadEntities": 0, "unreadClasses": 0, "physicalKeys": []},
}
ROWS_4 = account_rows("accounts", "accounts", "customers")
projected("accounts in one collection", ONE_PICTURE, ROWS_4, ACCOUNTS)
projected("a collection for each kind", ONE_PICTURE, account_rows("CheckingAccount", "SavingsAccount", "Customer"), ACCOUNTS)
projected("rows in another order", ONE_PICTURE, ROWS_4[::-1], ACCOUNTS)
projected("only what is behind the table's rows",
          {"/ok/nodes/0/label": "Rainy day", "/ok/nodes/2": None, "/ok/edges/1": None, "/ok/report/rows": 1},
          ROWS_4, ACCOUNTS, rows=[{"name": "Rainy day"}])
projected("patterns that say which query they are of give each node and edge its citations",
          {"/ok/nodes/0/provenance/cites": [0, 2], "/ok/nodes/2/provenance/cites": [1, 2],
           # What each query gave, in the order of `cites`: here one the values, the other the link.
           "/ok/nodes/0/provenance/gave/1": {"relationships": [{"property": BANK + "hasCustomer", "count": 1, "node": bank_id("Customer", "customerId", "C-1")}]},
           "/ok/nodes/0/provenance/source": "bank-eu", "/ok/edges/0/provenance/gave": None,
           "/ok/edges/0/provenance": {"source": "bank-eu", "cites": [2]}},
          ROWS_4, [{**each, "answer": 2 if each.get("kind") == "relationship" else int(each["subject"] == {"var": "customer"})} for each in ACCOUNTS], sourceId="bank-eu")
projected("a tenant and a source",
          {"/ok/nodes/0/locator/sourceId": "bank-eu", "/ok/nodes/0/provenance": {"source": "bank-eu"},
           "/ok/edges/0/provenance": {"source": "bank-eu"},
           "/ok/nodes/0/id": bank_id("Account", "accountId", "A-100").replace("Account:", "Account:tenant=acme:")},
          ROWS_4, ACCOUNTS, tenantId="acme", sourceId="bank-eu")
projected("an OPTIONAL that did not match adds nothing",
          {"/ok/nodes/0/attributeState": {BANK + "limit": "partial", BANK + "name": "partial"}, "/ok/nodes/1": None, "/ok/edges": [],
           "/ok/nodes/0/label": "A-1"},
          [{"a": "accounts/1", "id": "A-1", "n": None, "c": None}],
          [pattern("?a a Account"), pattern("?a accountId ?id"), pattern("?a name ?n", None, [["n"]]),
           pattern("?a hasCustomer ?c", None, [["c"]]), pattern("?c a Customer", None, [["c"]])])
projected("without its key an entity is ephemeral, and the store's id stays inside",
          {"/ok/nodes/0/identityKind": "ephemeral", "/ok/nodes/0/label": "Account", "/ok/nodes/0/locator": None, "/ok/nodes/1/id": None,
           "/ok/report/unidentified": [{"class": BANK + "Account", "keys": [BANK + "accountId"], "count": 1}]},
          [{"a": "accounts/1"}, {"a": "accounts/1"}], [pattern("?a a Account")])
projected("two values of a key identify nothing",
          {"/ok/nodes/0/identityKind": "ephemeral", "/ok/nodes/0/attributes": {BANK + "accountId": ["A-1", "A-2"]}, "/ok/nodes/1": None},
          [{"a": "accounts/1", "id": "A-2"}, {"a": "accounts/1", "id": "A-1"}],
          [pattern("?a a Account"), pattern("?a accountId ?id")])
projected("keys too large to be read exactly do not make different entities one",
          {"/ok/nodes/0/identityKind": "ephemeral", "/ok/nodes/1/identityKind": "ephemeral", "/ok/nodes/2": None, "/ok/nodes/0/locator": None,
           "/ok/report/unidentified": [{"class": BANK + "Company", "keys": [BANK + "vat"], "count": 2}]},
          [{"c": "companies/1", "v": 2**64, "l": "NL"}, {"c": "companies/2", "v": 2**64 + 1, "l": "NL"}],
          [pattern("?c a Company"), pattern("?c vat ?v"), pattern("?c country ?l")])
projected("two records with one key are one node",
          {"/ok/nodes/0/attributes": {BANK + "accountId": "A-1", BANK + "name": ["Holiday", "Household"]},
           "/ok/nodes/0/classes": [BANK + "CheckingAccount", BANK + "SavingsAccount"], "/ok/nodes/0/label": "A-1",
           "/ok/nodes/1": None, "/ok/edges/0/source": bank_id("Account", "accountId", "A-1"),
           "/ok/edges/0/target": bank_id("Account", "accountId", "A-1"), "/ok/edges/0/label": None, "/ok/edges/1": None},
          [{"a": "x/1", "b": "y/1", "i": "A-1", "n": "Household", "m": "Holiday"}],
          [pattern("?a a CheckingAccount"), pattern("?b a SavingsAccount"), pattern("?a accountId ?i"), pattern("?b accountId ?i"),
           pattern("?a name ?n"), pattern("?b name ?m"), pattern("?a replaces ?b")])
projected("a store's own field is not an identity, and is not shown",
          {"/ok/nodes/0/identityKind": "ephemeral", "/ok/nodes/0/attributes": None, "/ok/report/ambiguous/0/count": 1, "/ok/report/physicalKeys": [BANK + "Desk"],
           "/ok/report/unidentified": [{"class": BANK + "Desk", "keys": [], "count": 1}]},
          [{"d": "desks/7", "k": "7"}], [pattern("?d a Desk"), pattern("?d _key ?k", "property")])
projected("an IRI names an entity whose class has no key",
          {"/ok/nodes/0/id": "https://example.org/id/leeds", "/ok/nodes/0/identityKind": "canonical", "/ok/nodes/0/label": "leeds",
           "/ok/nodes/0/locator": None, "/ok/report/unidentified": []},
          [{"b": "https://example.org/id/leeds"}], [pattern("?b a Branch")])
projected("a class comes from a property's domain and range, not from a field called type",
          {"/ok/nodes/0/class": BANK + "Account", "/ok/nodes/1/class": BANK + "Customer", "/ok/nodes/0/attributes": {BANK + "type": "Branch"}},
          [{"a": "accounts/1", "c": "customers/1", "t": "Branch"}], [pattern("?a hasCustomer ?c"), pattern("?a type ?t")])
projected("a class the ontology does not have stays as it is",
          {"/ok/nodes/0/class": BANK + "Vault", "/ok/nodes/0/label": "Vault", "/ok/nodes/0/identityKind": "ephemeral"},
          [{"v": "vaults/1"}], [pattern("?v a Vault")])
projected("a value that may be a store's id is reported, not shown",
          {"/ok/nodes/0/attributes": {BANK + "note": "On hold"}, "/ok/nodes/0/attributeState": {BANK + "seenAt": "partial"}, "/ok/nodes/1": None,
           "/ok/edges": [], "/ok/report/ambiguous": [{"property": BANK + "seenAt", "count": 1}]},
          [{"b": "branches/1", "s": "terminals/9", "n": "On hold"}],
          [pattern("?b a Branch"), pattern("?b seenAt ?s", "property"), pattern("?b note ?n", "property")])
projected("a constant is a value only where its type is known",
          {"/ok/nodes/0/attributes": {BANK + "limit": 500, BANK + "name": "Household"},
           "/ok/nodes/0/attributeState/https:~1~1example.org~1bank#rate": "partial"},
          [{"a": "accounts/1"}], [pattern("?a a Account"), pattern('?a name "Household"'), pattern('?a limit "500"'), pattern('?a rate "5"')])
projected("an undeclared predicate that the query follows is an edge, though the service says property",
          {"/ok/edges/0/property": BANK + "ownedBy", "/ok/edges/0/target": bank_id("Customer", "customerId", "C-9"), "/ok/edges/1": None,
           "/ok/nodes/0/attributes": {BANK + "accountId": "A-1"}, "/ok/report/ambiguous": []},
          [{"a": "accounts/1", "i": "A-1", "s": "customers/9", "c": "C-9"}],
          [pattern("?a accountId ?i", "property"), pattern("?a ownedBy ?s", "property"), pattern("?s customerId ?c", "property")])
projected("ids inside lists and objects are not shown",
          {"/ok/nodes/0/attributes": {BANK + "tags": ["new", "vip"]}, "/ok/report/ambiguous": [
              {"property": BANK + "owner", "count": 1}, {"property": BANK + "refs", "count": 1}]},
          [{"b": "branches/1", "p": BANK + "refs", "o": ["customers/1"]}, {"b": "branches/1", "p": BANK + "owner", "o": {"_key": "7"}},
           {"b": "branches/1", "p": BANK + "tags", "o": ["new", "vip"]}],
          [pattern("?b a Branch"), pattern("?b ?p ?o")])
projected("a stored field's value is not a class",
          {"/ok/nodes/0/class": BANK + "Account", "/ok/nodes/0/identityKind": "canonical", "/ok/report/unreadClasses": 1},
          [{"a": "accounts/1", "i": "A-1", "t": "checking"}], [pattern("?a a ?t", "type"), pattern("?a accountId ?i", "property")])
COMPANY = [{"c": "parties/1", "v": 77, "l": "DE", "t": ""}]
COMPANY_KEYS = [pattern("?c vat ?v", "property"), pattern("?c country ?l", "property"), pattern("?c trade ?t", "property")]
COMPANY_FACTS = {"/ok/nodes/0/identityKind": "canonical", "/ok/nodes/0/label": "DE, 77", "/ok/report/unidentified": [],
                 "/ok/nodes/0/locator": {"classIri": BANK + "Company", "keys": {BANK + "vat": 77, BANK + "country": "DE"}},
                 "/ok/nodes/0/id": bank_id("Party", "vat", "77") + "&" + bank_id("", "country", "DE").split(":", 3)[3]}
projected("a company called a company", COMPANY_FACTS, COMPANY, [pattern("?c a Company", "type"), *COMPANY_KEYS])
projected("a company called a party is the same node", COMPANY_FACTS, COMPANY, [pattern("?c a Party", "type"), *COMPANY_KEYS])
projected("a key given as a constant", {"/ok/nodes/0/id": COMPANY_FACTS["/ok/nodes/0/id"]}, [{"c": "parties/1"}],
          [pattern("?c a Company", "type"), pattern('?c vat "077"', "property"), pattern('?c country "DE"', "property")])
projected("one more property, the key of another class, does not change an id",
          {"/ok/nodes/0/id": bank_id("Customer", "customerId", "C-1"), "/ok/nodes/0/locator/classIri": BANK + "Customer"},
          [{"c": "customers/1", "i": "C-1", "a": "A-1"}],
          [pattern("?c a Customer", "type"), pattern("?c customerId ?i", "property"), pattern("?c accountId ?a", "property")])
projected("a key and a label with no definition of their own are read",
          {"/ok/nodes/0/identityKind": "canonical", "/ok/nodes/0/label": "Nut 3/4", "/ok/report/ambiguous": []},
          [{"p": "parts/1", "s": "AB/12", "t": "Nut 3/4"}],
          [pattern("?p a Part"), pattern("?p sku ?s", "property"), pattern("?p title ?t", "property")],
          ontology={"ref": BANK_ONTOLOGY["ref"], "classes": [bank_class("Part", ["sku"], labelProperty=BANK + "title")]})
projected("a class that follows from another one is left out",
          {"/ok/nodes/0/class": BANK + "SavingsAccount", "/ok/nodes/0/classes": None},
          [{"a": "accounts/1", "i": "A-1"}],
          [pattern("?a a Account", "type"), pattern("?a a SavingsAccount", "type"), pattern("?a accountId ?i", "property")])
projected("a class stays beside a subclass that the ontology does not define",
          {"/ok/nodes/0/label": "Nut 3/4", "/ok/nodes/0/classes": [BANK + "Part", BANK + "Spare"]},
          [{"p": "parts/1", "s": "AB/12", "t": "Nut 3/4"}],
          [pattern("?p a Part", "type"), pattern("?p a Spare", "type"), pattern("?p sku ?s", "property"), pattern("?p title ?t", "property")],
          ontology={"ref": BANK_ONTOLOGY["ref"], "classes": [bank_class("Part", ["sku"], labelProperty=BANK + "title")],
                    "subClassEdges": [{"subClass": BANK + "Spare", "superClass": BANK + "Part", "confidence": 1}]})
projected("an empty key is a missing one",
          {"/ok/nodes/0/identityKind": "ephemeral", "/ok/report/unidentified/0/keys": [BANK + "accountId"]},
          [{"a": "accounts/1", "i": ""}], [pattern("?a a Account", "type"), pattern("?a accountId ?i", "property")])
projected("rows of a GROUP BY do not hold the graph", {"/ok/nodes": [], "/ok/meta/refusal/code": "NO_GRAPH", "/ok/report/rows": 1},
          [{"c": "customers/1", "n": 3}], [pattern("?a hasCustomer ?c", "relationship")], widened=False)
projected("cut at the row limit", {"/ok/meta/truncated": {"shown": 2, "reason": "row limit"}, "/ok/nodes/0/label": "Household"},
          ROWS_4, ACCOUNTS, {"truncated": True})
projected("no rows is an empty graph", {"/ok/nodes": [], "/ok/meta/refusal": None}, [], ACCOUNTS)
projected("rows without a graph shape are refused", {"/ok/nodes": [], "/ok/meta/refusal/code": "NO_GRAPH"}, ROWS_4, None)
projected("rows with no entity are refused",
          {"/ok/nodes": [], "/ok/meta/refusal/code": "NO_GRAPH", "/ok/report/unreadEntities": 1},
          [{"a": 7}, {"a": 7}], [pattern("?a a Account")])

# The keys of a class, and the picture of an ontology on its own.
def keys(name, class_iri, expect):
    cases.append({"name": f"keys: {name}", "op": "identityKeys", "input": {"ontology": BANK_ONTOLOGY, "classIri": BANK + class_iri},
                  "expect": {f"/ok/{field}": value for field, value in expect.items()}})


keys("a subclass has those of its root", "SavingsAccount",
     {"rootClass": BANK + "Account", "keys": [BANK + "accountId"], "physical": False})
keys("a subclass that declares its own", "Company", {"rootClass": BANK + "Party", "keys": [BANK + "vat", BANK + "country"]})
keys("a class with none", "Party", {"keys": [], "physical": False})
keys("a store's own field is none", "Desk", {"keys": [], "physical": True})


def summary(name, expect, properties, classes=None, below=(), **fields):
    classes = classes or [bank_class("Account", instanceCount=1204, uncoveredFraction=0.25), bank_class("Customer", instanceCount=0),
                          bank_class("Branch")]
    cases.append({"name": f"summary: {name}", "op": "classSummary", "expect": expect,
                  "input": {"ontology": {"ref": BANK_ONTOLOGY["ref"], "classes": classes, "properties": properties,
                                         **({"subClassEdges": [{"subClass": BANK + one, "superClass": BANK + other, **more} for one, other, more in below]} if below else {})},
                            **fields}})


HELD = bank_property("hasCustomer", "object", "Account", BANK + "Customer")
HOLDS = bank_property("holds", "object", "Customer", BANK + "Account")
summary("a node for each class and an edge for each relationship",
        {"/ok/nodes/0/id": BANK + "Account", "/ok/nodes/0/attributes": {"instanceCount": 1204, "uncoveredFraction": 0.25},
         "/ok/nodes/1/attributeState": {"instanceCount": "partial"}, "/ok/nodes/2/attributes": {"instanceCount": 0},
         "/ok/edges/0/source": BANK + "Account", "/ok/edges/0/target": BANK + "Customer", "/ok/edges/1": None,
         "/ok/meta": {"abstractionLevel": "classSummary"}, "/ok/report/unplaced": []},
        [HELD, bank_property("name", "datatype", "Account")])
for which, pair in (("one of them says so", [HELD, {**HOLDS, "inverseOf": HELD["iri"]}]),
                    ("the other says so", [{**HELD, "inverseOf": HOLDS["iri"]}, HOLDS])):
    summary(f"a pair of inverses is one edge, {which}",
            {"/ok/edges/0/property": HELD["iri"], "/ok/edges/1": None, "/ok/report/unplaced": []}, pair)
summary("of two inverses the one that says what it connects",
        {"/ok/edges/0/property": HOLDS["iri"], "/ok/edges/1": None, "/ok/report/unplaced": []},
        [{**HELD, "domain": [], "inverseOf": HOLDS["iri"]}, HOLDS])
summary("of three relationships around one inverse none is lost",
        {"/ok/edges/0/property": BANK + "a", "/ok/edges/1/property": BANK + "c", "/ok/edges/2": None, "/ok/report/unplaced": []},
        [{**bank_property("a", "object", "Customer", BANK + "Account"), "inverseOf": BANK + "b"},
         bank_property("b", "object", "Account", BANK + "Account"),
         {**bank_property("c", "object", "Branch", BANK + "Account"), "inverseOf": BANK + "b"}])
summary("a relationship that does not say what it connects is reported",
        {"/ok/edges": [], "/ok/report/unplaced": [HELD["iri"]]}, [{**HELD, "range": []}])
summary("a class that the ontology does not have says nothing",
        {"/ok/edges": [], "/ok/report/unplaced": [HELD["iri"]]}, [{**HELD, "domain": [BANK + "Any"]}])
SUB_CLASS_OF = "http://www.w3.org/2000/01/rdf-schema#subClassOf"
summary("a subclass is linked to its parent, and to nothing that is not there",
        {"/ok/edges/0": {"id": "urn:cgv:edge:" + quote(SUB_CLASS_OF, safe="") + f":{BANK}Branch->{BANK}Account",
                         "source": BANK + "Branch", "target": BANK + "Account", "property": SUB_CLASS_OF, "label": "Subclass of"},
         "/ok/edges/1": None, "/ok/report/unplaced": []},
        [], below=[("Branch", "Account", {}), ("Customer", "Any", {}), ("Customer", "Customer", {}), ("Branch", "Account", {})])
GUESSED = {"proposed": True, "confidence": 0.4}
summary("a proposed subclass says so, unless it is asserted as well",
        {"/ok/edges/0/attributes": None, "/ok/edges/1/attributes": GUESSED, "/ok/edges/2": None},
        [], below=[("Branch", "Account", {}), ("Branch", "Account", GUESSED), ("Customer", "Account", GUESSED)])
summary("an edge has the count of its links, if somebody counted",
        {"/ok/edges/0/attributes": {"instanceCount": 1187}, "/ok/edges/1/attributes": None, "/ok/edges/2": None},
        [HELD, HOLDS],
        linkCounts=[{"property": HELD["iri"], "source": BANK + "Account", "target": BANK + "Customer", "count": 1187},
                    {"property": HOLDS["iri"], "source": BANK + "Account", "target": BANK + "Customer", "count": 5}])
summary("only the classes asked for", {"/ok/nodes/0/id": BANK + "Customer", "/ok/nodes/1": None, "/ok/edges": []}, [HELD],
        classIris=[BANK + "Customer"])

# From a data fabric's answer to a graph. fabric_answers.json holds what a fabric answered over made-up companies in two
# sources, with only the fields that are read; answers written here are for what those do not show.
CONCEPT = "urn:arango-sparql:concept#"
FUNCTION = "urn:cdf:fn#"
FABRIC_ANSWERS = json.loads(Path(__file__).with_name("fabric_answers.json").read_text(encoding="utf-8"))


def concept(name, key, label):
    return {"iri": CONCEPT + name, "label": name, "keyFields": [CONCEPT + key], "labelProperty": CONCEPT + label}


def concept_property(name, *domain, kind="datatype", range_="http://www.w3.org/2001/XMLSchema#string"):
    return {"iri": CONCEPT + name, "label": name, "kind": kind, "domain": [CONCEPT + one for one in domain], "range": [range_]}


FABRIC_ONTOLOGY = {
    "ref": {"system": "external", "ontology_id": "companies", "version": "1"},
    "classes": [concept("Account", "accountId", "accountName"), concept("Document", "documentId", "title"),
                concept("Contact", "contactId", "fullName")],
    "subClassEdges": [],
    "properties": [concept_property("accountId", "Account", "Document", "Contact"), concept_property("accountName", "Account"),
                   concept_property("region", "Account"), concept_property("parentAccountId", "Account"),
                   concept_property("documentId", "Document"), concept_property("title", "Document"),
                   concept_property("contactId", "Contact"), concept_property("fullName", "Contact"),
                   concept_property("parentAccount", "Account", kind="object", range_=CONCEPT + "Account"),
                   concept_property("documentsToAccounts", "Document", kind="object", range_=CONCEPT + "Account")],
}


def concept_link(name, from_, from_property, to, to_property):
    return {"relationship": name, "iri": CONCEPT + name, "from": from_, "fromProperty": from_property, "to": to, "toProperty": to_property}


FABRIC_CATALOG = {
    "conceptBase": CONCEPT,
    "sources": [{"sourceId": "postgresql:crm", "joinKeys": ["accountId"],
                 "concepts": [{"name": name, "iri": CONCEPT + name} for name in ("Account", "Contact")]},
                {"sourceId": "arango:documents", "joinKeys": ["accountId"], "concepts": [{"name": "Document", "iri": CONCEPT + "Document"}]}],
    "links": [concept_link("parentAccount", "Account", "parentAccountId", "Account", "accountId"),
              concept_link("documentsToAccounts", "Document", "accountId", "Account", "accountId")],
}


def concept_id(cls, key, value):
    return f"urn:cgv:{quote(CONCEPT + cls, safe='')}:{quote(CONCEPT + key, safe='')}={value}"


def account_id(value):
    return concept_id("Account", "accountId", value)


def document_id(value):
    return concept_id("Document", "documentId", value)


def relates(name, source, target, **more):
    """What to expect of an edge: its ends, and that it is stored nowhere."""
    return {"id": f"urn:cgv:edge:{quote(name, safe='')}:{source}->{target}", "source": source, "target": target,
            "property": name, "synthetic": True, **more}


def fabric(name, expect, answer, catalog=FABRIC_CATALOG, ontology=FABRIC_ONTOLOGY, **fields):
    envelope = FABRIC_ANSWERS[answer] if isinstance(answer, str) else answer
    cases.append({"name": f"fabric: {name}", "op": "projectCdfEnvelope", "expect": expect,
                  "input": {"ontology": ontology, "envelope": envelope, "catalog": catalog, **fields}})


def answered(pattern_, rows, select="*", **fields):
    return {"status": "grounded", "bindings": rows, "conceptual_sparql":
            f"PREFIX c: <{CONCEPT}> PREFIX cdf: <{FUNCTION}> SELECT {select} WHERE {{ {pattern_} }}", **fields}


ABOUT = CONCEPT + "documentsToAccounts"
ABOUT_EDGES = {f"/ok/edges/{n}": relates(ABOUT, document_id(d), account_id(a), label="documentsToAccounts")
               for n, (d, a) in enumerate((("D-1", "A-1"), ("D-2", "A-1"), ("D-3", "A-3")))}
fabric("two sources joined by value are linked, and the link is stored nowhere",
       {**ABOUT_EDGES, "/ok/edges/3": None, "/ok/nodes/0/id": account_id("A-1"), "/ok/nodes/0/label": "Aster Foods",
        "/ok/nodes/0/provenance": {"source": "postgresql:crm", "cites": [0]}, "/ok/nodes/2/provenance": {"source": "arango:documents", "cites": [1]},
        "/ok/nodes/0/locator/sourceId": "postgresql:crm", "/ok/nodes/5": None, "/ok/citations/0/nativeLanguage": "SQL",
        "/ok/citations/1/nativeLanguage": "AQL", "/ok/citations/2": None}, "value_join")
fabric("the same entities when only their keys are selected", {**ABOUT_EDGES, "/ok/nodes/5": None, "/ok/report/unbound": []}, "keys_only")
fabric("the same links when the question names the relationship", {**ABOUT_EDGES, "/ok/nodes/5": None}, "relationship")
fabric("a declared join key links without a declared link",
       {"/ok/edges/0": relates(CONCEPT + "accountId", document_id("D-1"), account_id("A-1"), label="accountId"), "/ok/edges/3": None,
        "/ok/report/undeclaredJoins": []}, "keys_only", {**FABRIC_CATALOG, "links": []})
fabric("without a catalog nothing is linked, and the join is reported",
       {"/ok/edges": [], "/ok/nodes/0/provenance": None, "/ok/nodes/4/id": document_id("D-3"),
        "/ok/report/undeclaredJoins": [[CONCEPT + "accountId"]]}, "keys_only", None)
fabric("names alone identify nothing: refused, with the keys to ask for",
       {"/ok/nodes": [], "/ok/meta/refusal/code": "NO_GRAPH",
        "/ok/report/unbound": [{"variable": "a", "class": CONCEPT + "Account", "keys": [CONCEPT + "accountId"], "rows": 3},
                               {"variable": "d", "class": CONCEPT + "Document", "keys": [CONCEPT + "documentId"], "rows": 3}]}, "names_only")
fabric("a class linked to itself",
       {"/ok/edges/0": relates(CONCEPT + "parentAccount", account_id("A-2"), account_id("A-1"), label="parentAccount"),
        "/ok/edges/1/source": account_id("A-3"), "/ok/edges/2": None, "/ok/nodes/3": None}, "parents")
fabric("a computed rank and family are the node's attributes",
       {"/ok/nodes/0/attributes/urn:cdf:fn#pageRank": 0.4005449591280654, "/ok/nodes/1/attributes/urn:cdf:fn#component": "A-1",
        "/ok/nodes/4": None, "/ok/edges": []}, "analytics")
SHORTEST = FUNCTION + "shortestPath"
fabric("a path goes through the entity before, and one start gives each its distance",
       {"/ok/edges/0": relates(SHORTEST, account_id("A-1"), account_id("A-2"), label="Shortest path", attributes={FUNCTION + "distance": 1}),
        "/ok/edges/1": relates(SHORTEST, account_id("A-2"), account_id("A-3"), label="Shortest path", attributes={FUNCTION + "distance": 2}),
        "/ok/edges/2": None, "/ok/nodes/2/attributes/urn:cdf:fn#distance": 2, "/ok/nodes/0/attributes/urn:cdf:fn#distance": 0}, "paths_parent")
fabric("with several starts a distance is only the path's",
       {"/ok/edges/1": relates(SHORTEST, account_id("A-1"), account_id("A-3"), label="Shortest path", attributes={FUNCTION + "distance": 2}),
        "/ok/edges/3": None, "/ok/nodes/2/attributes": {CONCEPT + "accountId": "A-3"}}, "paths")
fabric("the start of a path is drawn although the rows leave it out",
       {"/ok/nodes/0/id": account_id("A-1"), "/ok/edges/0/source": account_id("A-1"), "/ok/edges/1/target": account_id("A-3"), "/ok/edges/2": None,
        "/ok/edges/1/attributes": {FUNCTION + "distance": 2}},
       answered('?b a c:Account ; c:accountId ?k ; cdf:shortestPath [ cdf:from "A-1" ; cdf:distance ?d ] FILTER(?d > 0)',
                [{"k": "A-2", "d": 1}, {"k": "A-3", "d": 2}]))
fabric("a refusal keeps its reason and draws nothing", {"/ok/nodes": [], "/ok/meta/refusal/code": "REFUSED", "/ok/report/unbound": []}, "unknown")
fabric("a refusal by a policy keeps its code", {"/ok/nodes": [], "/ok/meta/refusal/code": "masked_variable_is_join_key"}, "masked")
fabric("a refusal because a source failed names the source",
       {"/ok/nodes": [], "/ok/meta/refusal/code": "REFUSED", "/ok/meta/failedSources": ["arango:documents"]}, "failed")
fabric("a partial answer is drawn and says what failed",
       {"/ok/meta/partial": True, "/ok/meta/failedSources": ["arango:documents"], "/ok/nodes/3/id": account_id("A-4"), "/ok/edges": []}, "partial")
fabric("a masked name is no name",
       {"/ok/nodes/0/label": "A-1", "/ok/nodes/0/attributes": {CONCEPT + "accountId": "A-1"},
        "/ok/nodes/0/attributeState": {CONCEPT + "accountName": "masked", CONCEPT + "parentAccountId": "partial", CONCEPT + "region": "partial"},
        "/ok/report/masked": [CONCEPT + "accountName"]}, "masked_name")
fabric("a withheld source is counted and never named",
       {**ABOUT_EDGES, "/ok/meta/withheldSources": 1, "/ok/nodes/2/id": document_id("D-1"), "/ok/nodes/2/provenance": None,
        "/ok/nodes/2/locator/sourceId": None, "/ok/citations/1": {"withheld": True}}, "withheld")
fabric("a masked key does not make different entities one",
       {"/ok/nodes": [], "/ok/meta/refusal/code": "NO_GRAPH", "/ok/report/masked": [CONCEPT + "accountId"], "/ok/report/unbound/0/variable": "a"},
       answered("?a a c:Account ; c:accountId ?k ; c:accountName ?n",
                [{"k": "[REDACTED]", "n": "Aster Foods"}, {"k": "hmac-sha256:" + "0a" * 32, "n": "Cedar Labs"}]))
fabric("a key too large to be read exactly does not make different entities one",
       {"/ok/nodes": [], "/ok/meta/refusal/code": "NO_GRAPH",
        "/ok/report/unbound": [{"variable": "a", "class": CONCEPT + "Account", "keys": [], "rows": 2}]},
       answered("?a a c:Account ; c:accountId ?k ; c:accountName ?n", [{"k": 2**64, "n": "Aster Foods"}, {"k": 2**64 + 1, "n": "Cedar Labs"}]))
fabric("a large key that the question states is exact",
       {"/ok/nodes/0/id": account_id("18446744073709551617"), "/ok/nodes/0/identityKind": "canonical", "/ok/nodes/1": None},
       answered("?a a c:Account ; c:accountId 18446744073709551617 ; c:accountName ?n", [{"n": "Aster Foods"}]))
fabric("two that only share the key of a third are not linked",
       {"/ok/edges": [], "/ok/nodes/1/id": document_id("D-1"), "/ok/report/undeclaredJoins": [[CONCEPT + "accountId"]]},
       answered("?p a c:Contact ; c:contactId ?c ; c:accountId ?k . ?d a c:Document ; c:documentId ?doc ; c:accountId ?k",
                [{"c": "P-1", "doc": "D-1", "k": "A-1"}]))
fabric("with the third in the question both are linked to it",
       {"/ok/edges/0": relates(CONCEPT + "accountId", concept_id("Contact", "contactId", "P-1"), account_id("A-1"), label="accountId"),
        "/ok/edges/1": relates(ABOUT, document_id("D-1"), account_id("A-1"), label="documentsToAccounts"), "/ok/edges/2": None, "/ok/report/undeclaredJoins": []},
       answered("?p a c:Contact ; c:contactId ?c ; c:accountId ?k . ?d a c:Document ; c:documentId ?doc ; c:accountId ?k . ?a a c:Account ; c:accountId ?k",
                [{"c": "P-1", "doc": "D-1", "k": "A-1"}]))
fabric("two names for one entity are one node and no join",
       {"/ok/nodes/0/label": "Aster Foods", "/ok/nodes/1": None, "/ok/edges": [], "/ok/report/undeclaredJoins": []},
       answered("?a a c:Account ; c:accountId ?k . ?b a c:Account ; c:accountId ?k ; c:accountName ?name", [{"k": "A-1", "name": "Aster Foods"}]))
fabric("an optional part is drawn only for the rows that have it",
       {"/ok/nodes/2/id": document_id("D-1"), "/ok/nodes/3": None, "/ok/edges/0/target": account_id("A-1"), "/ok/edges/1": None},
       answered("?a a c:Account ; c:accountId ?k OPTIONAL { ?d a c:Document ; c:documentId ?doc ; c:accountId ?k }",
                [{"k": "A-1", "doc": "D-1"}, {"k": "A-2", "doc": None}]))
fabric("a count beside a key draws what the key names",
       {"/ok/nodes/0/id": account_id("A-1"), "/ok/nodes/0/label": "Aster Foods", "/ok/nodes/1": None, "/ok/edges": [],
        "/ok/report/unbound": [{"variable": "d", "class": CONCEPT + "Document", "keys": [CONCEPT + "documentId"], "rows": 1}]},
       answered("?a a c:Account ; c:accountId ?k ; c:accountName ?name . ?d a c:Document ; c:accountId ?k",
                [{"k": "A-1", "name": "Aster Foods", "n": 2}], "?k ?name (COUNT(?d) AS ?n)"))
fabric("a constant is a value of the entity, with its datatype",
       {"/ok/nodes/0/attributes": {CONCEPT + "accountId": "A-1", CONCEPT + "region": "EU", CONCEPT + "seats": 12}},
       answered('?a a c:Account ; c:accountId ?k ; c:region "EU" ; c:seats 12', [{"k": "A-1"}]))
fabric("the oldest read of a source that is out of date",
       {"/ok/meta/staleSources": [{"source": "arango:documents", "asOf": "2026-11-30T08:00:00+00:00"}], "/ok/meta/partial": None},
       answered("?a a c:Account ; c:accountId ?k", [{"k": "A-1"}], retrieval_path=[
           {"source_id": "arango:documents", "stale": True, "as_of": "2026-12-01T08:00:00+00:00"}, {"source_id": "postgresql:crm", "stale": False},
           {"source_id": "arango:documents", "stale": True, "as_of": "2026-11-30T08:00:00+00:00"}]))
fabric("an empty answer is an empty graph and says why",
       {"/ok/nodes": [], "/ok/meta/refusal": None, "/ok/report/emptyReason": "No rows at arango:documents.", "/ok/report/unbound": []},
       answered("?a a c:Account", [], empty_reason={"code": "no_rows_at_source", "message": "No rows at arango:documents.", "sources": ["arango:documents"]}))
fabric("a query of another shape is refused by name",
       {"/ok/nodes": [], "/ok/meta/refusal": {"code": "NO_GRAPH", "message": "This answer's query has UNION, which cannot be drawn."}},
       answered("{ ?a a c:Account ; c:accountId ?k } UNION { ?a a c:Contact }", [{"k": "A-1"}]))
fabric("rows without their query are refused", {"/ok/nodes": [], "/ok/meta/refusal/code": "NO_GRAPH"},
       {"status": "grounded", "bindings": [{"k": "A-1"}], "conceptual_sparql": None, "citations": None})
fabric("what is not a plain relationship is named", {"/ok/nodes/1": None, "/ok/report/skipped": [CONCEPT + "parentAccount"]},
       answered("?a a c:Account ; c:accountId ?k ; c:parentAccount+ ?b", [{"k": "A-1"}]))

# Where two things could be taken for one another, or something could go missing without a word.
def without(ontology, *names):
    return {**ontology, "properties": [p for p in ontology["properties"] if p["iri"] not in [CONCEPT + name for name in names]]}


def link_to_account(source, target, **more):
    return relates(ABOUT, source, target, label="documentsToAccounts", **more)


PARTIES = {"ref": {"system": "external", "ontology_id": "parties", "version": "1"}, "properties": [],
           "classes": [{"iri": CONCEPT + "Party", "label": "Party"}, {"iri": CONCEPT + "Employee", "label": "Employee", "keyFields": [CONCEPT + "staffId"]},
                       {"iri": CONCEPT + "Customer", "label": "Customer", "keyFields": [CONCEPT + "customerId"]}],
           "subClassEdges": [{"subClass": CONCEPT + sub, "superClass": CONCEPT + "Party"} for sub in ("Employee", "Customer")]}
fabric("the same value of two different keys is two entities", {"/ok/nodes/1/identityKind": "canonical", "/ok/nodes/2": None},
       answered("?e a c:Employee ; c:staffId ?s . ?u a c:Customer ; c:customerId ?i", [{"s": "5", "i": "5"}]), ontology=PARTIES)
fabric("an optional part is not drawn because something else gives its variable a value",
       {"/ok/nodes/0/attributes": {CONCEPT + "accountId": "A-1"}, "/ok/edges": [], "/ok/report/skipped": [CONCEPT + "region"]},
       answered('?a a c:Account ; c:accountId ?k . VALUES ?r { "EU" } OPTIONAL { ?a c:region ?r }', [{"k": "A-1", "r": "EU"}]))
fabric("a key as a number and as text is one key",
       {"/ok/nodes/0/id": account_id("1"), "/ok/nodes/0/identityKind": "canonical", "/ok/nodes/2": None, "/ok/report/unidentified": [],
        "/ok/edges/0": relates(SHORTEST, account_id("1"), account_id("2"), label="Shortest path", attributes={FUNCTION + "distance": 1})},
       answered('?b a c:Account ; c:accountId ?k ; cdf:shortestPath [ cdf:from "1" ; cdf:distance ?l ; cdf:parent ?p ]',
                [{"k": 1, "l": 0, "p": None}, {"k": 2, "l": 1, "p": "1"}]))
fabric("a declared link gives its ends their class",
       {"/ok/nodes/0/id": account_id("A-1"), "/ok/nodes/0/class": CONCEPT + "Account", "/ok/report/unbound": [],
        "/ok/edges/0": relates(ABOUT, document_id("D-1"), account_id("A-1"))},
       answered("?d a c:Document ; c:documentId ?doc ; c:documentsToAccounts ?a . ?a c:accountId ?k", [{"doc": "D-1", "k": "A-1"}]),
       ontology=without(FABRIC_ONTOLOGY, "documentsToAccounts"))
WIDER = {**FABRIC_ONTOLOGY, "classes": [*FABRIC_ONTOLOGY["classes"], {"iri": CONCEPT + "Party", "label": "Party"}, {"iri": CONCEPT + "KeyAccount", "label": "KeyAccount"}],
         "subClassEdges": [{"subClass": CONCEPT + "Account", "superClass": CONCEPT + "Party"},
                           {"subClass": CONCEPT + "KeyAccount", "superClass": CONCEPT + "Account"}]}
fabric("a declared link to an entity of a wider class is still stored nowhere", {"/ok/edges/0/synthetic": True, "/ok/edges/1": None},
       answered("?d a c:Document ; c:documentId ?doc ; c:documentsToAccounts ?a . ?a a c:Party",
                [{"doc": "D-1", "a": "https://companies.example/A-1"}]), ontology=WIDER)
fabric("a link's name between other classes is a stored relationship", {"/ok/edges/0/synthetic": None, "/ok/edges/0/property": ABOUT, "/ok/edges/1": None},
       answered("?d a c:Document ; c:documentId ?doc ; c:documentsToAccounts ?p . ?p a c:Contact ; c:contactId ?c", [{"doc": "D-1", "c": "P-1"}]))
fabric("an entity of a narrower class is linked by its join key",
       {"/ok/edges/0/property": CONCEPT + "accountId", "/ok/edges/0/synthetic": True, "/ok/edges/1": None, "/ok/report/undeclaredJoins": []},
       answered("?a a c:KeyAccount ; c:accountId ?k . ?d a c:Document ; c:documentId ?doc ; c:accountId ?k", [{"k": "A-1", "doc": "D-1"}]),
       {**FABRIC_CATALOG, "links": []}, WIDER)
ONE_ACCOUNT = '?a a c:Account ; c:accountId "A-1" . ?d a c:Document ; c:documentId ?doc ; c:accountId "A-1"'
fabric("a key that the question fixes links as well", {"/ok/edges/0": link_to_account(document_id("D-1"), account_id("A-1")), "/ok/edges/1": None},
       answered(ONE_ACCOUNT, [{"doc": "D-1"}]))
fabric("a key that the question fixes is reported if nothing declares the join",
       {"/ok/edges": [], "/ok/report/undeclaredJoins": [[CONCEPT + "accountId"]]}, answered(ONE_ACCOUNT, [{"doc": "D-1"}]), None)
fabric("another value that the question fixes is not a join", {"/ok/nodes/1/id": document_id("D-1"), "/ok/edges": [], "/ok/report/undeclaredJoins": []},
       answered('?a a c:Account ; c:accountId ?k ; c:region "EU" . ?d a c:Document ; c:documentId ?doc ; c:region "EU"', [{"k": "A-1", "doc": "D-1"}]))
SAME = "?a a c:Account ; c:accountId ?k . ?d a c:Document ; c:documentId ?doc ; c:accountId ?j "
fabric("two variables that a condition makes equal are a join", {"/ok/edges/0": link_to_account(document_id("D-1"), account_id("A-1")), "/ok/edges/1": None},
       answered(SAME + "FILTER(?j = ?k)", [{"k": "A-1", "j": "A-1", "doc": "D-1"}]))
fabric("variables that need not be equal are no join", {"/ok/nodes/1/id": document_id("D-1"), "/ok/edges": []},
       answered(SAME + "FILTER(?j = ?k || ?k > 3)", [{"k": "A-1", "j": "A-1", "doc": "D-1"}]))
fabric("a condition in an optional part counts where that part does",
       {"/ok/edges/0": link_to_account(document_id("D-1"), account_id("A-1")), "/ok/edges/1": None, "/ok/nodes/3/id": document_id("D-2"), "/ok/nodes/4": None},
       answered(SAME + "OPTIONAL { ?a c:accountName ?n FILTER(?j = ?k) }",
                [{"k": "A-1", "j": "A-1", "doc": "D-1", "n": "Aster Foods"}, {"k": "A-2", "j": "A-7", "doc": "D-2", "n": None}]))
fabric("an optional part that matched nothing lacks nothing", {"/ok/nodes/0/id": account_id("A-1"), "/ok/nodes/1": None, "/ok/report/unbound": []},
       answered("?a a c:Account ; c:accountId ?k OPTIONAL { ?d a c:Document ; c:documentId ?doc ; c:accountId ?k }", [{"k": "A-1", "doc": None}]))
fabric("rows without their key are counted, beside others that have it",
       {"/ok/nodes/0/id": account_id("A-1"), "/ok/nodes/1": None,
        "/ok/report/unbound": [{"variable": "a", "class": CONCEPT + "Account", "keys": [], "rows": 1}]},
       answered("?a a c:Account ; c:accountId ?k ; c:accountName ?n", [{"k": "A-1", "n": "Aster Foods"}, {"k": None, "n": "Cedar Labs"}]))
TWO_HOLDERS = {**FABRIC_CATALOG, "sources": [*FABRIC_CATALOG["sources"], {"sourceId": "postgresql:billing", "concepts": [{"iri": CONCEPT + "Account"}]}]}
READ = [{"source_id": "postgresql:crm", "kind": "postgresql"}, {"source_id": "withheld", "kind": "withheld"}]
fabric("with a source withheld, what two sources hold is credited to neither",
       {"/ok/nodes/0/id": account_id("A-1"), "/ok/nodes/0/provenance": None, "/ok/nodes/0/locator/sourceId": None,
        "/ok/nodes/1/provenance/cites": [0], "/ok/nodes/1/provenance/source": "postgresql:crm"},
       answered("?a a c:Account ; c:accountId ?k . ?p a c:Contact ; c:contactId ?c", [{"k": "A-1", "c": "P-1"}], citations=READ,
                withheld_sources=["withheld"]), TWO_HOLDERS)
# A citation can also be marked, with the source's own name and query still in it.
MARKED = {"source_id": "arango:documents", "kind": "arango", "native_query": "FOR d IN documents RETURN d"}
HELD = answered("?a a c:Account ; c:accountId ?k", [{"k": "A-1"}], status="partial", failed_sources=["arango:documents"],
                retrieval_path=[{"source_id": "arango:documents", "stale": True, "as_of": "2026-12-01T08:00:00+00:00"}])
fabric("a citation that is marked as withheld tells nothing else, nor does the rest of the answer",
       {"/ok/citations": [{"withheld": True}, {"sourceId": "postgresql:crm", "kind": "postgresql"}], "/ok/meta/partial": True,
        "/ok/meta/failedSources": None, "/ok/meta/staleSources": [{"source": "withheld", "asOf": "2026-12-01T08:00:00+00:00"}]},
       {**HELD, "citations": [{**MARKED, "withheld": True}, {**READ[0], "copy_of": "arango:documents"}]})
COPY = {"source_id": "postgresql:mirror", "kind": "postgresql", "copy_of": "arango:documents"}
for how, given in (("a citation without a name", {"citations": [{"withheld": True}, COPY]}),
                   ("a citation of withheld", {"citations": [{"source_id": "withheld", "kind": "withheld"}, COPY]}),
                   ("the list of them", {"citations": [COPY], "withheld_sources": ["arango:documents"]})):
    fabric(f"beside a source withheld by {how}, a copy does not say what it is one of",
           {f"/ok/citations/{len(given['citations']) - 1}": {"sourceId": "postgresql:mirror", "kind": "postgresql"},
            **({"/ok/meta/failedSources": None, "/ok/meta/staleSources/0/source": "withheld", "/ok/meta/withheldSources": 1} if "withheld_sources" in given else {})},
           {**HELD, **given})
fabric("a copy of a source that is cited openly says so, also beside a withheld one",
       {"/ok/citations/1/copyOf": "arango:documents"}, {**HELD, "citations": [{"withheld": True}, COPY, MARKED]})
fabric("a mark that cannot be read withholds, and so does one without a name",
       {"/ok/citations": [{"withheld": True}] * 3}, {**HELD, "citations": [{**MARKED, "withheld": "yes"}, {**MARKED, "kind": "Withheld"}, {"withheld": True}]})
fabric("a mark that says no withholds nothing",
       {"/ok/citations/0/nativeQuery": MARKED["native_query"], "/ok/citations/1/withheld": None, "/ok/meta/failedSources": ["arango:documents"]},
       {**HELD, "citations": [{**MARKED, "withheld": False}, {**MARKED, "withheld": None}]})
fabric("a source that another citation gives openly keeps its name",
       {"/ok/citations/0": {"withheld": True}, "/ok/citations/1/sourceId": "arango:documents", "/ok/meta/failedSources": ["arango:documents"],
        "/ok/meta/staleSources/0/source": "arango:documents"},
       {**HELD, "citations": [{**MARKED, "withheld": True}, MARKED]})
fabric("a query with a base is refused by name",
       {"/ok/nodes": [], "/ok/meta/refusal": {"code": "NO_GRAPH", "message": "This answer's query has BASE, which cannot be drawn."}},
       {"status": "grounded", "bindings": [{"k": "A-1"}], "conceptual_sparql": f"BASE <{CONCEPT}> SELECT * {{ ?a a <Account> ; <accountId> ?k }}"})

# Two of these at once.
DOCS_OF = {**FABRIC_CATALOG, "links": [concept_link("accountsDocuments", "Account", "accountId", "Document", "accountId")]}
fabric("a link that starts at the entity the key identifies is one edge",
       {"/ok/edges/0": relates(CONCEPT + "accountsDocuments", account_id("A-1"), document_id("D-1")), "/ok/edges/1": None},
       answered("?a a c:Account ; c:accountId ?k . ?d a c:Document ; c:documentId ?doc ; c:accountId ?k", [{"k": "A-1", "doc": "D-1"}]), DOCS_OF)
PLAIN_KEY = "?a a c:Account ; c:accountId ?k ; c:accountName ?n"
fabric("a key selected under another name is the key", {"/ok/nodes/0/id": account_id("A-1"), "/ok/meta/refusal": None, "/ok/report/unbound": []},
       answered(PLAIN_KEY, [{"id": "A-1", "n": "Aster Foods"}], "(?k AS ?id) ?n"))
fabric("a key bound to another name is the key", {"/ok/nodes/0/id": account_id("A-1"), "/ok/report/unbound": []},
       answered(PLAIN_KEY + " BIND(?k AS ?id)", [{"id": "A-1", "n": "Aster Foods"}], "?id ?n"))
fabric("a masked key is not read from its other name", {"/ok/nodes": [], "/ok/report/masked": [CONCEPT + "accountId"]},
       answered(PLAIN_KEY, [{"k": "[REDACTED]", "id": "A-1", "n": "Aster Foods"}], "?k (?k AS ?id) ?n"))
NAME_STATE = "/ok/nodes/{}/attributeState/" + (CONCEPT + "accountName").replace("/", "~1")
HIDDEN_NAME = {"/ok/nodes/0/label": "A-1", "/ok/nodes/0/attributes": {CONCEPT + "accountId": "A-1"}, NAME_STATE.format(0): "masked"}
fabric("a masked value selected under another name is hidden all the same", HIDDEN_NAME,
       answered(PLAIN_KEY, [{"k": "A-1", "called": "[REDACTED]"}], "?k (?n AS ?called)"))
fabric("only the entity whose value is masked is marked",
       {**HIDDEN_NAME, "/ok/nodes/1/label": "Birch Retail", NAME_STATE.format(1): None},
       answered(PLAIN_KEY, [{"k": "A-1", "n": "[REDACTED]"}, {"k": "A-2", "n": "Birch Retail"}]))
fabric("with one of two values masked, the other is not all", {NAME_STATE.format(0): "partial", "/ok/nodes/0/label": "Aster Foods"},
       answered(PLAIN_KEY, [{"k": "A-1", "n": "[REDACTED]"}, {"k": "A-1", "n": "Aster Foods"}]))
fabric("an OPTIONAL with a masked value did match",
       {"/ok/edges/0": relates(CONCEPT + "documentsToAccounts", document_id("D-1"), account_id("A-1"), label="documentsToAccounts"), "/ok/edges/1": None,
        "/ok/nodes/1/attributeState/" + CONCEPT + "title": "masked"},
       answered("?a a c:Account ; c:accountId ?k OPTIONAL { ?d a c:Document ; c:documentId ?doc ; c:title ?t ; c:documentsToAccounts ?a }",
                [{"k": "A-1", "doc": "D-1", "t": "[REDACTED]"}]))
REACHED = '?b a c:Account ; cdf:shortestPath [ cdf:from "A-1" ; cdf:distance ?l ; cdf:parent ?p ]'
IRIS = [{"b": f"https://companies.example/A-{n + 1}", "l": n, "p": f"A-{n}" if n else None} for n in range(3)]
fabric("a path between entities whose key is not selected is left out, with the key to ask for",
       {"/ok/nodes/2/id": "https://companies.example/A-3", "/ok/nodes/3": None, "/ok/edges": [], "/ok/report/skipped": [SHORTEST],
        "/ok/nodes/2/attributes": {FUNCTION + "distance": 2},
        "/ok/report/unbound": [{"variable": "b", "class": CONCEPT + "Account", "keys": [CONCEPT + "accountId"], "rows": 3}]},
       answered(REACHED, IRIS, "?b ?l ?p"))
fabric("with the key as well the path is whole",
       {"/ok/nodes/2/id": account_id("A-3"), "/ok/nodes/3": None, "/ok/edges/1/source": account_id("A-2"), "/ok/edges/2": None, "/ok/report/unbound": []},
       answered(REACHED + " . ?b c:accountId ?k", [{**row, "k": f"A-{n + 1}"} for n, row in enumerate(IRIS)], "?b ?k ?l ?p"))
fabric("a path to an entity whose key is masked is left out, as to one without a key",
       {"/ok/nodes/0/id": "https://companies.example/A-3", "/ok/edges/0/source": account_id("A-1"), "/ok/edges/0/target": account_id("A-2"), "/ok/edges/1": None},
       answered(REACHED + " . ?b c:accountId ?k", [{**row, "k": "[REDACTED]" if n == 2 else f"A-{n + 1}"} for n, row in enumerate(IRIS)], "?b ?k ?l ?p"))
fabric("an equality holds everywhere if it does so once",
       {"/ok/edges/0": link_to_account(document_id("D-1"), account_id("A-1")), "/ok/edges/1": None},
       answered(SAME + "OPTIONAL { ?a c:accountName ?n FILTER(?j = ?k) } FILTER(?j = ?k)", [{"k": "A-1", "j": "A-1", "doc": "D-1", "n": None}]))
PARENT = "?a a c:Account ; c:accountId ?k ; c:parentAccount ?b . ?b a c:Account ; c:accountId ?j"
fabric("a relationship that one source answers is stored there, although it is a link too",
       {"/ok/edges/0/synthetic": None, "/ok/edges/0/provenance": {"source": "postgresql:crm", "cites": [0]}, "/ok/edges/1": None},
       answered(PARENT, [{"k": "A-2", "j": "A-1"}], citations=[{"source_id": "postgresql:crm", "kind": "postgresql"}]))
STARTS = "?a a c:Account ; c:accountId ?s . ?b a c:Account ; c:accountId ?k ; cdf:shortestPath [ cdf:from ?a ; cdf:distance ?l ; cdf:parent ?p ]"
fabric("an edge that paths from several starts share has no distance",
       {"/ok/edges/1/source": account_id("A-2"), "/ok/edges/1/target": account_id("A-3"), "/ok/edges/1/attributes": None, "/ok/edges/2": None,
        "/ok/report/skipped": [FUNCTION + "distance"]},
       answered(STARTS, [{"s": "A-1", "k": "A-2", "l": 1, "p": "A-1"}, {"s": "A-1", "k": "A-3", "l": 2, "p": "A-2"},
                         {"s": "A-2", "k": "A-3", "l": 1, "p": "A-2"}]))
fabric("a distance from an unknown start is not the entity's own",
       {"/ok/nodes/2/id": account_id("A-3"), "/ok/nodes/2/attributes": {CONCEPT + "accountId": "A-3"},
        "/ok/report/unbound": [{"variable": "a", "class": CONCEPT + "Account", "keys": [], "rows": 1}]},
       answered(STARTS.replace(" ; cdf:parent ?p", ""), [{"s": "A-1", "k": "A-2", "l": 1}, {"s": None, "k": "A-3", "l": 2}]))
HEALTH = {**FABRIC_ONTOLOGY, "classes": [*FABRIC_ONTOLOGY["classes"], concept("Health", "accountId", "score")]}
HELD_TWICE = {**FABRIC_CATALOG, "links": [], "sources": [*FABRIC_CATALOG["sources"], {
    "sourceId": "clickhouse:usage", "joinKeys": ["accountId"], "concepts": [{"iri": CONCEPT + "Health"}]}]}
fabric("two classes with one key are linked once",
       {"/ok/edges/0": relates(CONCEPT + "accountId", account_id("A-1"), concept_id("Health", "accountId", "A-1"), label="accountId"),
        "/ok/edges/1": None, "/ok/report/undeclaredJoins": []},
       answered("?a a c:Account ; c:accountId ?k . ?h a c:Health ; c:accountId ?k ; c:score ?s", [{"k": "A-1", "s": 7}]), HELD_TWICE, HEALTH)
fabric("an optional part of which nothing is selected is named",
       {"/ok/nodes/0/attributes": {CONCEPT + "accountId": "A-1"}, "/ok/nodes/1": None, "/ok/report/skipped": [CONCEPT + "parentAccountId", CONCEPT + "region"]},
       answered('?a a c:Account ; c:accountId ?k OPTIONAL { ?a c:region "EU" ; c:parentAccountId ?p }', [{"k": "A-1"}], "?k"))

# What to ask a fabric for: the keys that a question leaves out, and the relationships that a catalog declares.
HEAD = f"PREFIX c: <{CONCEPT}> "


def IRI(name):
    return f"<{CONCEPT}{name}>"


def widen(name, question, wanted, added, ontology=FABRIC_ONTOLOGY, **more):
    cases.append({"name": f"widen: {name}", "op": "widenFabricQuery", "input": {"ontology": ontology, "catalog": FABRIC_CATALOG, "sparql": HEAD + question},
                  "expect": {"/ok/sparql": HEAD + wanted, "/ok/added": added, "/ok/refusal": None, **more}})


widen("keys that the question has are selected",
      "SELECT ?name WHERE { ?a a c:Account ; c:accountId ?k ; c:accountName ?name }",
      "SELECT ?name ?k WHERE { ?a a c:Account ; c:accountId ?k ; c:accountName ?name }", ["k"])
widen("keys that it does not have are asked for",
      "SELECT ?name ?title { ?a a c:Account ; c:accountName ?name ; c:accountId ?k . ?d a c:Document ; c:title ?title ; c:accountId ?k } LIMIT 5",
      f"SELECT ?name ?title ?k ?d_documentId {{ ?a a c:Account ; c:accountName ?name ; c:accountId ?k . ?d {IRI('documentId')} ?d_documentId . "
      "?d a c:Document ; c:title ?title ; c:accountId ?k } LIMIT 5", ["k", "d_documentId"])
widen("a question that has them stays as it is", "SELECT ?k { ?a a c:Account ; c:accountId ?k }", "SELECT ?k { ?a a c:Account ; c:accountId ?k }", [])
widen("a key that it fixes or renames is there", "SELECT (?k AS ?id) ?n { ?a a c:Account ; c:accountId ?k ; c:accountName ?n . ?b a c:Account ; c:accountId 'A-1' }",
      "SELECT (?k AS ?id) ?n { ?a a c:Account ; c:accountId ?k ; c:accountName ?n . ?b a c:Account ; c:accountId 'A-1' }", [])
widen("in an optional part the key is asked for there", "SELECT ?k ?t WHERE { ?a a c:Account ; c:accountId ?k OPTIONAL { ?d a c:Document ; c:title ?t ; c:accountId ?k } }",
      f"SELECT ?k ?t ?d_documentId WHERE {{ ?a a c:Account ; c:accountId ?k OPTIONAL {{ ?d {IRI('documentId')} ?d_documentId . ?d a c:Document ; c:title ?t ; c:accountId ?k }} }}",
      ["d_documentId"])
widen("with every column selected only the key is asked for", "SELECT * { ?a a c:Account ; c:accountName 'Søren\u2019s' }",
      f"SELECT * {{ ?a {IRI('accountId')} ?a_accountId . ?a a c:Account ; c:accountName 'Søren\u2019s' }}", ["a_accountId"])
widen("a name that is taken is not used again", "SELECT ?n { ?a a c:Account ; c:accountName ?n ; c:region ?a_accountId }",
      f"SELECT ?n ?a_accountId_ {{ ?a {IRI('accountId')} ?a_accountId_ . ?a a c:Account ; c:accountName ?n ; c:region ?a_accountId }}", ["a_accountId_"])
widen("without a declared key the entity itself is selected", "SELECT ?s { ?t a c:Ticket ; c:severity ?s }", "SELECT ?s ?t { ?t a c:Ticket ; c:severity ?s }", ["t"])
widen("with one more column all rows are asked for", "SELECT DISTINCT ?s { ?t a c:Ticket ; c:severity ?s }", "SELECT ?s ?t { ?t a c:Ticket ; c:severity ?s }", ["t"])
widen("with no more columns the rows stay distinct", "SELECT DISTINCT ?k { ?a a c:Account ; c:accountId ?k }",
      "SELECT DISTINCT ?k { ?a a c:Account ; c:accountId ?k }", [])
widen("a key is not asked for in an optional part that only mentions the entity",
      "SELECT ?n { OPTIONAL { ?d c:about ?a } ?a a c:Account ; c:accountName ?n }",
      f"SELECT ?n ?a_accountId ?d {{ OPTIONAL {{ ?d c:about ?a }} ?a {IRI('accountId')} ?a_accountId . ?a a c:Account ; c:accountName ?n }}", ["a_accountId", "d"])
PARTLY = "{ ?a a c:Account ; c:accountName ?n OPTIONAL { ?a c:accountId ?k . ?d a c:Document ; c:documentId ?i ; c:accountId ?k } }"
widen("a key that only an optional part has is asked for outside it", f"SELECT ?n ?i {PARTLY}",
      f"SELECT ?n ?i ?a_accountId {PARTLY.replace('{ ?a a', '{ ?a ' + IRI('accountId') + ' ?a_accountId . ?a a', 1)}", ["a_accountId"])
COUNTED = "SELECT ?region (COUNT(?d) AS ?n) WHERE { ?a a c:Account ; c:region ?region ; c:accountId ?k . ?d a c:Document ; c:accountId ?k } GROUP BY ?region"
widen("a count stays as it is", COUNTED, COUNTED, [])


def widen_from(name, question, wanted, added):
    widen(f"from a node, {name}", question, wanted, added)
    cases[-1]["input"]["nodes"] = ["n"]


NODE = "?n a c:Account ; c:accountId ?p . FILTER(?p = 'A-1')"
widen_from("what has no key is still found", f"SELECT ?t {{ {NODE} ?d c:about ?n . ?d a c:Document ; c:title ?t }} LIMIT 5",
           f"SELECT ?t ?d_documentId ?p {{ {NODE} ?d c:about ?n . ?d a c:Document ; c:title ?t OPTIONAL {{ ?d {IRI('documentId')} ?d_documentId . }} }} LIMIT 5",
           ["d_documentId", "p"])
widen_from("the rows stay distinct", f"SELECT DISTINCT ?t {{ {NODE} ?d a c:Document ; c:title ?t }}",
           f"SELECT DISTINCT ?t ?d_documentId ?p {{ {NODE} ?d a c:Document ; c:title ?t OPTIONAL {{ ?d {IRI('documentId')} ?d_documentId . }} }}",
           ["d_documentId", "p"])
widen_from("so many distinct rows are not told apart by what is not selected",
           f"SELECT DISTINCT ?d {{ {NODE} ?m a c:Account ; c:region ?r . ?d a c:Document ; c:about ?m }} LIMIT 5",
           f"SELECT DISTINCT ?d ?d_documentId ?p {{ {NODE} ?m a c:Account ; c:region ?r . ?d a c:Document ; c:about ?m OPTIONAL {{ ?d {IRI('documentId')} ?d_documentId . }} }} LIMIT 5",
           ["d_documentId", "p"])
widen_from("a key in an optional part is asked for there, after the rest", f"SELECT ?t {{ {NODE} OPTIONAL {{ ?d a c:Document ; c:title ?t }} }}",
           f"SELECT ?t ?d_documentId ?p {{ {NODE} OPTIONAL {{ ?d a c:Document ; c:title ?t OPTIONAL {{ ?d {IRI('documentId')} ?d_documentId . }} }} }}",
           ["d_documentId", "p"])
UNIONED = "SELECT ?k { { ?a c:accountId ?k } UNION { ?b c:region ?k } }"
widen("a question that cannot be drawn says so", UNIONED, UNIONED, [],
      **{"/ok/refusal": {"code": "NO_GRAPH", "message": "This question has UNION, which cannot be drawn."}})


def relation(property_, from_, from_property, to, to_property):
    return {"property": CONCEPT + property_, "from": CONCEPT + from_, "fromProperty": CONCEPT + from_property,
            "to": CONCEPT + to, "toProperty": CONCEPT + to_property}


cases.append({"name": "relations: links, and join keys where no link says more", "op": "fabricRelations",
              "input": {"ontology": FABRIC_ONTOLOGY, "catalog": FABRIC_CATALOG},
              "expect": {"/ok": [relation("accountId", "Contact", "accountId", "Account", "accountId"),
                                 relation("documentsToAccounts", "Document", "accountId", "Account", "accountId"),
                                 relation("parentAccount", "Account", "parentAccountId", "Account", "accountId")]}})
cases.append({"name": "relations: none without a catalog", "op": "fabricRelations",
              "input": {"ontology": FABRIC_ONTOLOGY, "catalog": None}, "expect": {"/ok": []}})


def fabrics(name, expect, *answers):
    cases.append({"name": f"fabric: {name}", "op": "projectCdfEnvelope", "expect": expect,
                  "input": {"ontology": FABRIC_ONTOLOGY, "catalog": FABRIC_CATALOG, "envelopes": list(answers)}})


NAMES = answered("?a a c:Account ; c:accountId ?k ; c:accountName ?n", [{"k": "A-1", "n": "Aster Foods"}, {"k": "A-2", "n": "Birch Retail"}],
                 citations=READ[:1], retrieval_path=[{"source_id": "postgresql:crm", "stale": True, "as_of": "2026-12-01T08:00:00+00:00"}])
TITLES = answered("?a a c:Document ; c:documentId ?k ; c:title ?n ; c:accountId ?x . ?b a c:Account ; c:accountId ?x", [{"k": "D-1", "n": "Renewal notes", "x": "A-1"}],
                  citations=[{"source_id": "arango:documents", "kind": "arango"}])
# What the sources ran for each of several answers. A node and an edge cite what their own source ran for the answers they are in.
RAN = {"source_id": "postgresql:crm", "kind": "postgresql"}
PEOPLE = answered("?p a c:Contact ; c:contactId ?c", [{"c": "P-1"}], citations=[{**RAN, "native_query": "SELECT contact"}])
CHILDREN = answered(PARENT, [{"k": "A-2", "j": "A-1"}], citations=[{**RAN, "native_query": "SELECT parent"}])
CRM = {"source": "postgresql:crm"}
fabrics("a node and an edge cite the queries of the answers that they are in",
        {"/ok/nodes/0/id": account_id("A-1"), "/ok/nodes/0/provenance/cites": [0, 2], "/ok/nodes/1/provenance/cites": [0, 2],
         "/ok/nodes/0/provenance/source": "postgresql:crm", "/ok/nodes/0/provenance/gave/0/properties/1": CONCEPT + "accountName",
         "/ok/nodes/0/provenance/gave/1/relationships/0/node": account_id("A-2"),
         "/ok/nodes/2/id": concept_id("Contact", "contactId", "P-1"), "/ok/nodes/2/provenance/cites": [1],
         "/ok/edges/0/provenance": {**CRM, "cites": [2]}, "/ok/edges/1": None, "/ok/citations/2/nativeQuery": "SELECT parent"},
        NAMES, PEOPLE, CHILDREN)
fabrics("a node does not cite what another source ran for the same answer",
        {"/ok/nodes/0/id": account_id("A-1"), "/ok/nodes/0/provenance": {**CRM, "cites": [1, 2]}, "/ok/nodes/1/id": document_id("D-1"),
         "/ok/nodes/1/provenance": {"source": "arango:documents", "cites": [0]}, "/ok/edges/0/provenance": None},
        {**TITLES, "citations": [*TITLES["citations"], {**RAN, "native_query": "SELECT account"}, {**RAN, "native_query": "SELECT region"}]})
fabrics("an answer with a citation that cannot be read does not say what the other query gave",
        {"/ok/nodes/0/provenance": {**CRM, "cites": [0]}, "/ok/citations/1": None},
        {**NAMES, "citations": [*NAMES["citations"], {"kind": "arango", "native_query": "FOR a IN accounts RETURN a"}]})
fabrics("a node of a source that is cited for another answer only has nothing to cite",
        {"/ok/nodes/2/id": concept_id("Contact", "contactId", "P-1"), "/ok/nodes/2/provenance": CRM}, NAMES, {**PEOPLE, "citations": []})
NOT_ALLOWED = {"status": "refused", "bindings": [], "refusal_reason": "Not allowed.", "withheld_sources": ["withheld"]}
fabrics("several answers are one graph, and the same name in two is not the same entity",
        {"/ok/nodes/0/label": "Aster Foods", "/ok/nodes/1/label": "Birch Retail", "/ok/nodes/2/label": "Renewal notes", "/ok/nodes/3": None,
         "/ok/edges/0": link_to_account(document_id("D-1"), account_id("A-1")), "/ok/edges/1": None, "/ok/citations/1/sourceId": "arango:documents",
         "/ok/meta/partial": None, "/ok/meta/staleSources/0/source": "postgresql:crm"}, NAMES, TITLES)
fabrics("of several answers one is refused", {"/ok/nodes/1/label": "Birch Retail", "/ok/meta/refusal": None, "/ok/meta/partial": True, "/ok/meta/withheldSources": 1},
        NAMES, NOT_ALLOWED)
fabrics("of several answers all are refused", {"/ok/nodes": [], "/ok/meta/refusal": {"code": "REFUSED", "message": "Not allowed."}, "/ok/meta/partial": None},
        NOT_ALLOWED, NOT_ALLOWED)

UNREAD = {"status": "grounded", "bindings": [{"k": "A-3"}]}
fabrics("of several answers one cannot be read", {"/ok/nodes/1/label": "Birch Retail", "/ok/nodes/2": None, "/ok/meta/refusal": None, "/ok/meta/partial": True,
                                                  "/ok/report/unreadable": "This answer does not say which query it is for."}, NAMES, UNREAD)

MENU_ONTOLOGY = {**TAXONOMY, "properties": [
    *reversed(TAXONOMY["properties"]),
    {"iri": "suppliedBy", "label": "Supplied By", "kind": "object", "domain": ["VendorAccount"], "range": ["Account"]},
    {"iri": "ownedBy", "label": "Owned By", "kind": "object", "domain": ["CustomerAccount"], "range": ["Account"],
     "unsupportedInMvp": True, "unsupportedReason": "It is a foreign key."},
    {"iri": "groupedWith", "label": "Grouped With", "kind": "object", "domain": ["CustomerAccount"], "range": ["Account"], "unsupportedInMvp": True},
    {"iri": "Zone", "label": 7, "kind": "object", "domain": [], "range": []},
]}

def legal(name, class_iri, iris):
    """The answer is places in the ontology's list, so the expected ones are looked up by IRI."""
    order = [p["iri"] for p in MENU_ONTOLOGY["properties"]]
    cases.append({"name": f"legal properties: {name}", "op": "legalProperties", "input": {"ontology": MENU_ONTOLOGY, "classIri": class_iri},
                  "expect": {"/ok": [order.index(iri) for iri in iris]}})
legal("those of the class and of the classes above it, by IRI", "TierOneCustomer", ["Zone", "groupedWith", "ownedBy", "riskScore", "transfersTo"])
legal("not those of a class below it", "Account", ["Zone", "riskScore", "transfersTo"])
legal("a class that is not in the ontology has those without a domain", "Unlisted", ["Zone"])

CANVAS = "https://arango.ai/ns/conceptual-graph-visualizer#Canvas"
def act(action, target, types, **more):
    return {"id": action, "label": action, "target": target, "applicableTypes": types, **more}
ACTIONS = [
    act("vendor check", "node", ["VendorAccount"]), act("audit", "node", ["Account"], databaseLocal=True), act("compare", "selection", []),
    act("either", "node", ["TierOneCustomer", "VendorAccount"]),
    act("trace", "edge", ["transfersTo"]), act("Explain", "edge", []), act("owner", "edge", ["ownedBy"]),
    act("zoom", "canvas", []), act("Refresh", "canvas", []), act("export", "canvas", [CANVAS]), act("of a class", "canvas", ["Account"]), act("elsewhere", "legend", []),
]
def offered(action, **more):
    return {"kind": "action", "id": action, "label": action, **more}
def along(iri, label, reason=None):
    return {"kind": "expand", "id": f"expand:{iri}", "label": f"Expand {label}", "propertyIri": iri, "disabled": reason is not None,
            **({} if reason is None else {"disabledReason": reason})}
def menu(name, context, want, actions=ACTIONS, ontology=MENU_ONTOLOGY):
    cases.append({"name": f"menu: {name}", "op": "contextMenu", "input": {"ontology": ontology, "actions": actions, "context": context},
                  "expect": {"/ok": want}})
def chosen(*classes):
    return {"target": "node", "nodes": [{"classes": list(c)} if isinstance(c, tuple) else {"class": c} for c in classes]}
ZONE, TRANSFERS = along("Zone", "Zone"), along("transfersTo", "Transfers To")
GROUPED = along("groupedWith", "Grouped With", "Traversal of relationships that are not stored as edges is not supported yet.")
OWNED, AUDIT = along("ownedBy", "Owned By", "It is a foreign key."), offered("audit", databaseLocal=True)
menu("the canvas has its actions only, by label with case set aside", {"target": "canvas"}, [offered("export"), offered("Refresh"), offered("zoom")])
menu("an edge has the actions for its property and those for any", {"target": "edge", "edgeProperty": "transfersTo"}, [offered("Explain"), offered("trace")])
menu("an edge without a property has the actions for any", {"target": "edge"}, [offered("Explain")])
menu("a node has the relationships of its class, then the actions for it as given", chosen("TierOneCustomer"),
     [ZONE, GROUPED, OWNED, TRANSFERS, AUDIT, offered("compare"), offered("either")])
menu("several nodes have what all of them allow", chosen("TierOneCustomer", "VendorAccount", "TierOneCustomer"),
     [ZONE, TRANSFERS, AUDIT, offered("compare"), offered("either")])
menu("a node of two classes has the relationships of the one it is drawn as, and the actions for both", chosen(("VendorAccount", "CustomerAccount")),
     [ZONE, GROUPED, OWNED, TRANSFERS, offered("vendor check"), AUDIT, offered("compare"), offered("either")])
menu("a node without a class has the actions for any", chosen(()), [offered("compare")])
menu("a node of a class that is not in the ontology", chosen("Unlisted"), [offered("compare")])
menu("one node without a class among several", chosen("Account", ""), [offered("compare")])
menu("no node", chosen(), [])
def takes(action, *parameters, types=("Account",)):
    return act(action, "node", list(types), parameters=[{"name": n, "classIri": c, "required": r} if c else {"name": n, "type": "string", "required": r} for n, c, r in parameters])
TAKING = [
    takes("one", ("since", None, True), ("account", "Account", True)),
    takes("first that must be filled", ("other", "Account", False), ("vendor", "VendorAccount", True), ("customer", "CustomerAccount", True), ("account", "Account", True)),
    takes("only optional", ("other", "Account", False), ("another", "Account", False)),
    takes("another class", ("vendor", "VendorAccount", True)),
    takes("no instance", ("since", None, True)),
]
def taken(action, name, **more):
    return offered(action, nodeInput=name, **more)
NOT_TAKEN = {"disabled": True, "disabledReason": "Its query has no input that takes this selection."}
menu("an action takes the node into an input for its class", chosen("TierOneCustomer"),
     [ZONE, GROUPED, OWNED, TRANSFERS, taken("one", "account"), taken("first that must be filled", "customer"), taken("only optional", "other"),
      offered("another class", **NOT_TAKEN), offered("no instance")], TAKING)
menu("several nodes go into an input that takes all of them", chosen("TierOneCustomer", "VendorAccount"),
     [ZONE, TRANSFERS, taken("one", "account"), taken("first that must be filled", "account"), taken("only optional", "other"),
      offered("another class", **NOT_TAKEN), offered("no instance")], TAKING)
menu("an action that takes a node runs for ten and no more", chosen(*["Account"] * 11),
     [ZONE, TRANSFERS, taken("one", "account", disabled=True, disabledReason="It runs for at most 10 nodes at once."), offered("no instance")], [TAKING[0], TAKING[4]])
menu("and for ten", chosen(*["Account"] * 10), [ZONE, TRANSFERS, taken("one", "account")], TAKING[:1])
ITSELF = [act("on itself", "canvas", ["https://example.org/bank"]), act("on another", "canvas", ["https://example.org/other"])]
menu("the canvas has the actions on the ontology itself", {"target": "canvas"}, [offered("on itself")], ITSELF, {**MENU_ONTOLOGY, "iri": "https://example.org/bank"})
menu("an ontology without a name has none on itself", {"target": "canvas"}, [], ITSELF)
def ends(action, *parameters):
    return act(action, "edge", ["transfersTo"], parameters=[{"name": n, "classIri": c, "required": r, **({"end": e} if e else {})} for n, c, r, e in parameters])
def linked(source, target):
    return {"target": "edge", "edgeProperty": "transfersTo", "ends": {"source": {"class": source}, "target": {"class": target}}}
def into(action, **inputs):
    return offered(action, edgeInputs=inputs)
ENDS = [
    ends("both", ("from", "Account", True, "source"), ("to", "Account", True, "target")),
    ends("customer only", ("to", "CustomerAccount", True, "target")),
    ends("may lack one", ("from", "Account", True, "source"), ("to", "CustomerAccount", False, "target"), ("other", "Account", True, None)),
    ends("neither", ("account", "Account", True, None)),
]
menu("the nodes of an edge go into the inputs for them", linked("VendorAccount", "TierOneCustomer"),
     [into("both", source="from", target="to"), into("customer only", target="to"), into("may lack one", source="from", target="to"), offered("neither")], ENDS)
menu("a node of an edge that is of another class than the input for it", linked("TierOneCustomer", "VendorAccount"),
     [into("both", source="from", target="to"), offered("customer only", **NOT_TAKEN), into("may lack one", source="from"), offered("neither")], ENDS)
menu("an edge whose nodes are not said", {"target": "edge", "edgeProperty": "transfersTo"},
     [offered("both", **NOT_TAKEN), offered("customer only", **NOT_TAKEN), offered("may lack one", **NOT_TAKEN), offered("neither")], ENDS)

# What an action takes from the values of what is selected.
XSD = "http://www.w3.org/2001/XMLSchema#"
VALUED = {"ref": TAXONOMY["ref"], "classes": [{"iri": iri, "label": iri} for iri in ("Account", "CustomerAccount", "VendorAccount")],
          "subClassEdges": [{"subClass": iri, "superClass": "Account"} for iri in ("CustomerAccount", "VendorAccount")], "properties": [
    *({"iri": iri, "label": label, "kind": "datatype", "domain": domain, "range": []} for iri, label, domain in [
        ("riskScore", "Risk Score", ["Account"]), ("number", "Account number", ["Account"]), ("opened", "Opened", []), ("tier", "Tier", ["CustomerAccount"]), ("amount", "Amount", ["transfersTo"])])]}
def valued(action, *parameters, target="node", types=("Account",)):
    """Each parameter is its name, its property, its datatype, and whether it is required."""
    return act(action, target, list(types), parameters=[
        {"name": n, "classIri": k, "required": r} if p is None else {"name": n, "property": p, "type": XSD + k, "required": r} for n, p, k, r in parameters])
def holding(class_iri="Account", keys=None, states=None, **attributes):
    return {"class": class_iri, "attributes": attributes, **({"attributeState": states} if states else {}), **({"locator": {"classIri": class_iri, "keys": keys}} if keys else {})}
def values(name, want, action, *nodes):
    """The last entry of the menu, which is the action."""
    menu(f"values: {name}", {"target": "node", "nodes": list(nodes)}, want, [action], VALUED)
def off(action, reason, **more):
    return [offered(action, disabled=True, disabledReason=reason, **more)]
RISKIER = valued("riskier", ("account", None, "Account", True), ("riskScore", "riskScore", "decimal", True), ("since", "since", "date", True))
values("a property of the node fills its input, and the others are asked for", [offered("riskier", nodeInput="account", values=[{"riskScore": "0.82"}])], RISKIER, holding(riskScore=0.82))
values("each node gives its own", [offered("riskier", nodeInput="account", values=[{"riskScore": "0.82"}, {"riskScore": "2"}])], RISKIER, holding(riskScore=0.82), holding("VendorAccount", riskScore=2))
for name, node, reason in [("that was not read", holding(states={"riskScore": "partial"}), "is not loaded."), ("that is not set", holding(riskScore=None), "is not set."), ("that is said not to be set", holding(states={"riskScore": "null"}), "is not set."),
                           ("that nobody speaks of", holding(), "is not known here."),
                           ("of several", holding(riskScore=[1, 2]), "has more than one value."), ("that is no number", holding(riskScore="high"), "does not fit the query.")]:
    values(f"one {name} switches the action off", off("riskier", f"Risk Score {reason}", nodeInput="account"), RISKIER, node)
values("one node of several without it is enough for that", off("riskier", "Risk Score is not known here.", nodeInput="account"), RISKIER, holding(riskScore=0.82), holding())
values("more than ten nodes", off("riskier", "It runs for at most 10 nodes at once.", nodeInput="account"), RISKIER, *[holding(riskScore=1)] * 11)
values("an action can take values and no node", [offered("alike", values=[{"riskScore": "0.5"}])], valued("alike", ("riskScore", "riskScore", "decimal", True)), holding(riskScore=0.5))
MAYBE = valued("maybe", ("account", None, "Account", True), ("riskScore", "riskScore", "decimal", False))
values("one that can be left out is, if it is not set", [offered("maybe", nodeInput="account", values=[{"riskScore": None}])], MAYBE, holding(riskScore=None))
values("but not if it was not read", off("maybe", "Risk Score is not loaded.", nodeInput="account"), MAYBE, holding(states={"riskScore": "partial"}))
values("nor if nobody speaks of it", off("maybe", "Risk Score is not known here.", nodeInput="account"), MAYBE, holding())
LOOSE = valued("loose", ("riskScore", "riskScore", "decimal", False))
values("an action that would take nothing at all is switched off", off("loose", "Its query has no input that takes this selection."), LOOSE, holding(riskScore=None))
values("also if only one of several nodes gives nothing", off("loose", "Its query has no input that takes this selection."), LOOSE, holding(riskScore=1), holding(riskScore=None))
values("a key is known where the attributes are not", [offered("keyed", values=[{"number": "7"}])], valued("keyed", ("number", "number", "string", True)),
       holding(keys={"number": 7}, states={"number": "partial"}))
TIERED = valued("tiered", ("account", None, "Account", True), ("tier", "tier", "string", True))
values("a property of only some of the nodes is asked for", [offered("tiered", nodeInput="account")], TIERED, holding("CustomerAccount", tier="gold"), holding("VendorAccount"))
values("and of all of them is taken", [offered("tiered", nodeInput="account", values=[{"tier": "gold"}])], TIERED, holding("CustomerAccount", tier="gold"))
values("an action for a value that is of another class", off("tier only", "Its query has no input that takes this selection."), valued("tier only", ("tier", "tier", "string", True)), holding("VendorAccount"))
values("an action that asks for values of its own only has nothing to do with the node", [], valued("own", ("least", "least", "decimal", True)), holding())
def typed(kind, value, text):
    values(f"{json.dumps(value)} as {kind}", off("typed", "Opened does not fit the query.") if text is None else [offered("typed", values=[{"opened": text}])],
           valued("typed", ("opened", "opened", kind, True)), holding(opened=value))
for kind, value, text in [
    ("decimal", 1e-7, "0.0000001"), ("decimal", "+1.50", "+1.50"), ("decimal", "1e3", None), ("decimal", ".", None), ("decimal", True, None), ("decimal", 2**60, None),
    ("integer", 2.0, "2"), ("integer", 2.5, None), ("integer", "-12", "-12"), ("integer", "", None), ("nonNegativeInteger", 3, "3"),
    ("double", 1e25, "10000000000000000000000000"), ("double", "1e3", "1e3"), ("double", "inf", None),
    ("boolean", True, "true"), ("boolean", "yes", None), ("string", 0.5, "0.5"), ("string", "", ""), ("string", {"a": 1}, None),
    ("date", "2026-02-03", "2026-02-03"), ("date", "2026-02-03Z", "2026-02-03Z"), ("date", "2026-02-03T10:00:00", None), ("date", "3 February", None),
    ("dateTime", "2026-02-03T10:00:00.5+01:00", "2026-02-03T10:00:00.5+01:00"), ("dateTime", "2026-02-03T10:00", None), ("dateTime", "é2026-02-03", None),
    ("gYear", "2026", "2026"),
]:
    typed(kind, value, text)
def paid(attributes, *parameters, target="transfersTo"):
    return ({"target": "edge", "edgeProperty": "transfersTo", "ends": {"source": {"class": "Account"}, "target": {"class": "Account"}}, "attributes": attributes},
            [valued("paid", *parameters, target="edge", types=(target,))])
def paying(name, want, attributes, *parameters):
    context, actions = paid(attributes, *parameters)
    menu(f"values: {name}", context, want, actions, VALUED)
AMOUNT = ("amount", "amount", "decimal", True)
paying("an edge fills an input for a property of its relationship", [offered("paid", values=[{"amount": "5"}])], {"amount": 5}, AMOUNT)
paying("an edge without the value", off("paid", "Amount is not known here."), {}, AMOUNT)
paying("an edge fills an input for any value that it has", [offered("paid", values=[{"memo": "rent"}])], {"memo": "rent"}, ("memo", "memo", "string", True))
paying("an edge has nothing for an action on something else", off("paid", "Its query has no input that takes this selection."), {}, ("tier", "tier", "string", True))
paying("an action that asks for values of its own only has nothing to do with the edge", [], {}, ("least", "least", "decimal", True))
_context, _actions = paid({"amount": 5}, AMOUNT)
_actions[0]["parameters"].append({"name": "from", "classIri": "Account", "required": True, "end": "source"})
menu("values: an edge gives its node and its value", _context, [into("paid", source="from") | {"values": [{"amount": "5"}]}], _actions, VALUED)
def either(name, want, source, attributes, required=False, states=None):
    """An edge action with an input for a customer at its source, and one for a value."""
    context, actions = paid(attributes, ("memo", "memo", "string", True))
    context["ends"]["source"]["class"] = source
    actions[0]["parameters"].insert(0, {"name": "from", "classIri": "CustomerAccount", "required": required, "end": "source"})
    menu(f"values: {name}", {**context, **({"attributeState": states} if states else {})}, want, actions, VALUED)
either("a value is enough if the node of an edge does not fit and can be left out", [offered("paid", values=[{"memo": "rent"}])], "VendorAccount", {"memo": "rent"})
either("but not if the node is required", off("paid", "Its query has no input that takes this selection."), "VendorAccount", {"memo": "rent"}, True)
either("a value of an edge that is said not to be loaded", off("paid", "memo is not loaded."), "CustomerAccount", {}, states={"memo": "partial"})
_context, _actions = paid({"memo": None}, ("memo", "memo", "string", False))
_actions[0]["parameters"].insert(0, {"name": "from", "classIri": "CustomerAccount", "required": False, "end": "source"})
menu("values: an edge that would give nothing at all switches the action off", _context, off("paid", "Its query has no input that takes this selection."), _actions, VALUED)
_context, _actions = paid({}, ("memo", "memo", "string", True))
menu("values: also if it is all that the action takes", {**_context, "attributeState": {"memo": "partial"}}, off("paid", "memo is not loaded."), _actions, VALUED)
menu("values: the empty canvas gives none", {"target": "canvas"}, [offered("typed")], [valued("typed", ("opened", "opened", "date", True), target="canvas", types=())], VALUED)

# Themes and layers. The ontology of the base cases with one class of two parents.
LAYERED = copy.deepcopy(ONTOLOGY)
LAYERED["classes"] += [{"iri": "Sanctioned", "label": "Sanctioned"}, {"iri": "SanctionedVendor", "label": "Sanctioned Vendor"}]
LAYERED["subClassEdges"] += [{"subClass": "SanctionedVendor", "superClass": "VendorAccount", "confidence": 1.0},
                             {"subClass": "SanctionedVendor", "superClass": "Sanctioned", "confidence": 1.0}]


def layered(name, expect, *layers):
    cases.append({"name": f"layers: {name}", "op": "layerSpecs", "expect": expect,
                  "input": {"ontology": LAYERED, "layers": list(layers)}})


def styled(**styles):
    return {"styles": styles}


layered("a later layer wins on a class above", {
    "/ok/styles/classes": {"Account": {"color": "#ff0000"}, "CustomerAccount": {"size": 9}}},
    styled(classes={"CustomerAccount": {"color": "#0000ff", "size": 9}}), styled(classes={"Account": {"color": "#ff0000"}}))
layered("a class with two parents is told which style it has", {
    "/ok/styles/classes": {"VendorAccount": {"shape": "square"}, "Sanctioned": {"shape": "triangle"}, "SanctionedVendor": {"shape": "triangle"}}},
    styled(classes={"VendorAccount": {"shape": "square"}}), styled(classes={"Sanctioned": {"shape": "triangle"}}))
layered("rules run layer by layer, and one id replaces another in its place", {
    "/ok/styles/rules": [{"id": "b", "label": "new", "priority": 1}, {"id": "a", "priority": 2}, {"id": "c", "priority": 3}]},
    styled(rules=[{"id": "b", "priority": 1}, {"id": "a", "priority": 30}]), styled(rules=[{"id": "c"}, {"id": "b", "label": "new", "priority": 2}]))
layered("a replaced rule has the priority of the first one", {
    "/ok/styles/rules": [{"id": "a", "label": "new"}, {"id": "b", "enabled": False, "priority": 20}, {"id": "c", "priority": 30}]},
    styled(rules=[{"id": "a"}, {"id": "b", "priority": 20}]), styled(rules=[{"id": "c", "priority": 30}, {"id": "b", "enabled": False, "priority": 1}, {"id": "a", "label": "new", "priority": 99}]))
layered("of everything else the last one wins", {
    "/ok/id": "theme", "/ok/layout": {"algorithm": "grid"}, "/ok/palette": {"theme": "arango", "seed": 7, "semantic": {"bad": "#aa0000", "good": "#00aa00"}},
    "/ok/styles/defaults": {"nodeSize": 8, "edgeWidth": 2}, "/ok/styles/relationships/transfersTo": {"width": 3, "lineStyle": "dotted"}},
    {"id": "host", "layout": {"algorithm": "grid"}, "palette": {"theme": "dark", "seed": 7, "semantic": {"bad": "#ff0000", "good": "#00aa00"}},
     **styled(defaults={"nodeSize": 8, "edgeWidth": 1}, relationships={"transfersTo": {"width": 1, "lineStyle": "dotted"}})},
    {"id": "theme", "palette": {"theme": "arango", "semantic": {"bad": "#aa0000"}},
     **styled(defaults={"edgeWidth": 2}, relationships={"transfersTo": {"width": 3}})})
layered("an empty border of a later layer wins", {
    "/ok/styles/classes": {"Account": {"color": "#ff0000", "borderColor": ""}, "CustomerAccount": {"size": 9}}},
    styled(classes={"Account": {"color": "#0000ff", "borderColor": "#0000ff"}, "CustomerAccount": {"borderColor": "#00ff00", "size": 9}}),
    styled(classes={"Account": {"color": "#ff0000", "borderColor": ""}}))
layered("a layer can take out a rule, and the result does not say so", {
    "/ok": {"styles": {"rules": [{"id": "a"}, {"id": "c"}]}}},
    {"withoutRules": ["x"], **styled(rules=[{"id": "a"}, {"id": "b"}])}, {"withoutRules": ["b", "gone"], **styled(rules=[{"id": "c"}])})
ABC = [{"id": "a", "priority": 5}, {"id": "b", "priority": 5}, {"id": "c", "priority": 9}]
layered("with an order of rules, a changed one keeps its place and the others are as they were", {
    "/ok": {"styles": {"rules": [{"id": "a", "priority": 1}, {"id": "b", "label": "new", "priority": 2}, {"id": "c", "priority": 3}, {"id": "d", "priority": 4}]}}},
    styled(rules=ABC), {"ruleOrder": [], **styled(rules=[{"id": "d", "priority": 1}, {"id": "b", "label": "new", "priority": 30}])})
layered("rules run in the order that is asked for, and one that is not in it after the one before it", {
    "/ok": {"styles": {"rules": [{"id": "first", "priority": 1}, {"id": "d", "priority": 2}, {"id": "b", "priority": 3}, {"id": "bb", "priority": 4}, {"id": "a", "priority": 5}]}}},
    styled(rules=[{"id": "first", "priority": 1}, *ABC, {"id": "bb", "priority": 6}]), {"ruleOrder": ["d", "gone", "b", "a", "b"], "withoutRules": ["c"], **styled(rules=[{"id": "d"}])})
layered("an order of rules is a list", {"/error": "layer 1: /ruleOrder is not a list"}, {}, {"ruleOrder": "b"})
layered("rules to take out are a list", {"/error": "layer 1: /withoutRules is not a list"}, {}, {"withoutRules": "b"})
layered("one that is no spec is refused", {"/error": "layer 1: /styles is not an object"}, {}, {"styles": []})


def opened(name, expect, theme):
    cases.append({"name": f"theme: {name}", "op": "openTheme", "expect": expect, "input": {"ontology": ONTOLOGY, "theme": theme}})


def carried(name, expect, styles=None):
    ontology = ONTOLOGY if styles is None else {**ONTOLOGY, "styles": styles}
    cases.append({"name": f"ontology look: {name}", "op": "ontologyLook", "expect": expect, "input": {"ontology": ontology}})


TIER_ONE = {"id": "https://example.org/tierOne", "label": "Tier one", "scope": "node", "class": "CustomerAccount", "when": {"property": "tier", "op": "=", "value": "1"}, "apply": {"size": 20}}
NOTHING = {"layer": {"styles": {}}, "setAside": [], "warnings": []}
carried("an ontology that carries none", {"/ok": NOTHING})
CARRIED = {"classes": {"Account": {"color": "#336699", "icon": "wallet"}}, "relationships": {"transfersTo": {"lineStyle": "dashed"}}, "rules": [TIER_ONE]}
carried("all of it is used", {"/ok": {**NOTHING, "layer": {"styles": CARRIED}}}, CARRIED)
carried("a rule that cannot be used does not take the others with it", {
    "/ok/layer/styles/rules": [TIER_ONE], "/ok/setAside/0/path": "/styles/rules/0/when/op", "/ok/setAside/2/message": 'Rule "Tier one": ["Account","Bank"] is not of type "string".',
    "/ok/setAside/1/path": "/styles/rules/2/id", "/ok/setAside/2/path": "/styles/rules/3/class", "/ok/setAside/3/path": "/styles/rules/4/when/property", "/ok/setAside/4": None},
    {"rules": [{**TIER_ONE, "id": "wrong", "label": "Wrong", "when": {"property": "tier", "op": "like", "value": "1"}}, TIER_ONE, {k: v for k, v in TIER_ONE.items() if k != "id"},
               {**TIER_ONE, "id": "two", "class": ["Account", "Bank"]}, {**TIER_ONE, "id": "old", "when": {"property": "oldScore", "op": ">", "value": 1}}]})
carried("a class does without the setting that is wrong, and a class that is gone without all", {
    "/ok/layer/styles/classes": {"Account": {"size": 12, "hoverInfoAttributes": ["tier"]}}, "/ok/layer/styles/relationships": {"transfersTo": {"width": 2}},
    "/ok/setAside/0/path": "/styles/classes/Account/color", "/ok/setAside/1/path": "/styles/classes/Account/colour", "/ok/setAside/2/path": "/styles/classes/Account/hoverInfoAttributes/0",
    "/ok/setAside/3/path": "/styles/classes/Gone~1Account", "/ok/setAside/4/path": "/styles/relationships/transfersTo/lineStyle", "/ok/setAside/5": None},
    {"classes": {"Account": {"size": 12, "color": ["#112233", "#445566"], "colour": "#112233", "hoverInfoAttributes": ["gone", "tier"]}, "Gone/Account": {"size": 3}},
     "relationships": {"transfersTo": {"width": 2, "lineStyle": "wavy"}}})
carried("a rule compares with a list only if it asks for one of several, and orders numbers only", {
    "/ok/layer/styles/rules/0/id": "in", "/ok/layer/styles/rules/1": None, "/ok/setAside/0/path": "/styles/rules/0/when/value", "/ok/setAside/1/path": "/styles/rules/2/when/value", "/ok/setAside/2/path": "/styles/rules/3/when/value", "/ok/setAside/3": None, "/ok/warnings": []},
    {"rules": [{**TIER_ONE, "id": op, "label": op, "when": {"property": "tier", "op": op.split()[0], "value": value}} for op, value in [("!=", ["1", "2"]), ("in", ["1", "2"]), ("in one", "1"), (">=", "2020-01-01")]]})
carried("a class of which no property to show is known shows what the class above does", {
    "/ok/layer/styles/classes": {"Account": {"hoverInfoAttributes": ["tier"]}}, "/ok/setAside/0/path": "/styles/classes/CustomerAccount/hoverInfoAttributes/0", "/ok/setAside/1": None},
    {"classes": {"Account": {"hoverInfoAttributes": ["tier"]}, "CustomerAccount": {"hoverInfoAttributes": ["gone"]}}})
carried("it carries classes, relationships and rules only", {
    "/ok/layer": {"styles": {}}, "/ok/setAside/0/path": "/styles/defaults", "/ok/setAside/1/path": "/styles/rules", "/ok/setAside/2": None}, {"defaults": {"nodeSize": 3}, "rules": {}, "classes": None})
carried("styles that are no styles", {"/ok/layer": {"styles": {}}, "/ok/setAside/0/path": "/styles", "/ok/setAside/1": None}, "blue")


THEME = {"themeVersion": "1.0", "spec": {key: value for key, value in BASE.items() if key != "layout"}}
OLD = copy.deepcopy(THEME)
OLD["spec"]["ontologyRef"]["version"] = "v0.9.0"
OLD["spec"]["layout"] = {"algorithm": "grid"}
OLD["spec"]["styles"]["classes"]["Closed/Account"] = {"color": "#333333", "shape": "square"}
OLD["spec"]["styles"]["rules"] = [
    {"id": "gone", "label": "Gone", "scope": "node", "class": "ClosedAccount", "when": {"property": "tier", "op": "=", "value": "1"}, "apply": {"size": 3}},
    {"id": "tier", "label": "Tier", "scope": "node", "class": "CustomerAccount", "when": {"property": "tier", "op": "=", "value": "1"}, "apply": {"size": 20}},
    {"id": "score", "label": "Score", "scope": "node", "when": {"property": "oldScore", "op": ">", "value": 1}, "apply": {"size": 30}}]
opened("one that fits", {"/ok/errors": [], "/ok/setAside": [], "/ok/spec/id": BASE["id"]}, THEME)
OFF = copy.deepcopy(THEME)
OFF["spec"]["styles"]["rules"] = [{**TIER_ONE, "enabled": False, "when": {"property": "oldScore", "op": ">", "value": 1}}, {**TIER_ONE, "id": "own", "enabled": False, "when": {"property": "oldScore", "op": ">", "value": 1}}]
cases.append({"name": "theme: a rule of the ontology that it turns off stays off when the ontology changes it", "op": "openTheme",
              "expect": {"/ok/errors": [], "/ok/spec/styles/rules": [{**TIER_ONE, "enabled": False}], "/ok/setAside/1/path": "/spec/styles/rules/1/when/property", "/ok/setAside/2": None},
              "input": {"ontology": {**ONTOLOGY, "styles": {"rules": [TIER_ONE]}}, "theme": OFF}})
opened("parts that do not fit are set aside, by their place in the theme", {
    "/ok/errors": [], "/ok/spec/layout": None, "/ok/spec/styles/rules/0/id": "tier", "/ok/spec/styles/rules/1": None,
    "/ok/spec/styles/classes/Closed~1Account": None, "/ok/spec/styles/classes/Account/icon": "user",
    "/ok/setAside/0/path": "/spec/layout", "/ok/setAside/1/path": "/spec/styles/classes/Closed~1Account",
    "/ok/setAside/2/path": "/spec/styles/rules/0/class", "/ok/setAside/3/path": "/spec/styles/rules/2/when/property", "/ok/setAside/4": None}, OLD)
KEPT = [{"iri": "urn:q:1", "turtle": "<urn:q:1> a <urn:T> ."}, {"iri": "urn:q:2", "turtle": "anything"}]
opened("its saved queries, without those that are none", {
    "/ok/errors": [], "/ok/queries": KEPT, "/ok/setAside/0/path": "/queries/1", "/ok/setAside/1/path": "/queries/3", "/ok/setAside/2/path": "/queries/4",
    "/ok/setAside/0/code": "THEME_QUERY", "/ok/setAside/3": None, "/ok/warnings": []},
    {**THEME, "queries": [KEPT[0], {"iri": "urn:q:3"}, KEPT[1], "text", {"iri": "urn:q:1", "turtle": "again"}]})
opened("saved queries that are not a list", {"/ok/errors": [], "/ok/queries": None, "/ok/setAside/0/path": "/queries", "/ok/setAside/1": None}, {**THEME, "queries": {}})
opened("one that cannot be used has no queries either", {"/ok/spec": None, "/ok/queries": None}, {**THEME, "queries": KEPT, "spec": {}})
opened("one for another ontology, with a part of a later version", {
    "/ok/errors": [], "/ok/warnings/0/code": "UNKNOWN_THEME_PART", "/ok/warnings/1/code": "OTHER_ONTOLOGY"},
    {**THEME, "actions": [], "spec": {**THEME["spec"], "ontologyRef": {"system": "external", "ontology_id": "bank", "version": "1"}}})
opened("an empty border is no error, and nothing to warn of", {"/ok/errors": [], "/ok/warnings": [], "/ok/spec/styles/classes/Account/borderColor": ""},
       {**THEME, "spec": {**THEME["spec"], "styles": {"classes": {"Account": {"color": "#ff0000", "icon": "user", "borderColor": ""}}}}})
opened("one with an error has no spec", {"/ok/spec": None, "/ok/errors/0/path": "/spec/styles/classes/Account/size"},
       {**THEME, "spec": {**THEME["spec"], "styles": {"classes": {"Account": {"size": 0}}}}})
WRONG = copy.deepcopy(OLD)
WRONG["spec"]["styles"]["rules"][1]["apply"]["size"] = 0
opened("an error is named by its place in the theme too", {"/ok/spec": None, "/ok/errors/0/path": "/spec/styles/rules/1/apply/size", "/ok/errors/1": None}, WRONG)
UNNAMED = copy.deepcopy(THEME)
UNNAMED["spec"]["styles"] = {
    "classes": {"Account": {"size": 4, "labelAttribute": "title", "hoverInfoAttributes": ["tier", "closedOn", "riskScore"]}, "CustomerAccount": {"labelAttribute": "name"}},
    "relationships": {"transfersTo": {"labelAttribute": "amount"}},
    "rules": [OLD["spec"]["styles"]["rules"][0], {**OLD["spec"]["styles"]["rules"][1], "apply": {"size": 3, "labelAttribute": "title"}}]}
opened("a property to show that is gone is set aside, and the rest of its part is used", {
    "/ok/errors": [], "/ok/spec/styles/classes": {"Account": {"size": 4, "hoverInfoAttributes": ["tier", "riskScore"]}, "CustomerAccount": {"labelAttribute": "name"}},
    "/ok/spec/styles/relationships/transfersTo/labelAttribute": "amount", "/ok/spec/styles/rules/0/apply": {"size": 3},
    "/ok/setAside/0/path": "/spec/styles/classes/Account/hoverInfoAttributes/1", "/ok/setAside/1/path": "/spec/styles/classes/Account/labelAttribute",
    "/ok/setAside/2/path": "/spec/styles/rules/0/class", "/ok/setAside/3/path": "/spec/styles/rules/1/apply/labelAttribute", "/ok/setAside/4": None}, UNNAMED)
LEAKING = copy.deepcopy(THEME)
LEAKING["spec"]["styles"]["classes"] = {"accounts:Customer": {"size": 4}, "Ledger": {"size": 4, "_id": "accounts/1"}, "Gone": {"size": 4}}
opened("a part with a collection's name is an error, and not set aside", {
    "/ok/spec": None, "/ok/setAside/0/path": "/spec/styles/classes/Gone", "/ok/setAside/1": None,
    "/ok/errors/0/path": "/spec/styles/classes/Ledger", "/ok/errors/1/code": "PHYSICAL_LEAKAGE"}, LEAKING)
opened("a display spec is no theme", {"/ok/spec": None, "/ok/errors/0/code": "INVALID_VERSION"}, BASE)
opened("a list is no theme", {"/ok/spec": None, "/ok/errors/0/code": "INVALID_ROOT"}, [])


def settings(name, expect, **asked):
    cases.append({"name": f"settings: {name}", "op": "styleSettings", "expect": expect, "input": {"ontology": ONTOLOGY, "spec": BASE, **asked}})


settings("what a class shows, and which class sets it", {
    "/ok/classes/TierOneCustomer/color": {"value": "#4e79a7", "from": "Account"},
    "/ok/classes/TierOneCustomer/borderColor": {"value": "#6e91b7"},
    "/ok/classes/TierOneCustomer/shape": {"value": "square", "from": "CustomerAccount"},
    "/ok/classes/TierOneCustomer/icon": {"value": "user", "from": "Account"},
    "/ok/classes/TierOneCustomer/size": {"value": 10.0},
    "/ok/classes/TierOneCustomer/hoverInfoAttributes": {"value": []},
    "/ok/classes/Account/labelAttribute": {"value": "name"},
    "/ok/classes/Account/color/from": "Account",
    "/ok/classes/Ledger": None,
    "/ok/relationships/transfersTo/color": {"value": "#9aa0a6", "from": "transfersTo"},
    "/ok/relationships/transfersTo/opacity": {"value": 1.0},
    "/ok/relationships/ownedBy/width": {"value": 1.5}},
    classes=["TierOneCustomer", "Account", "Ledger"], relationships=["transfersTo", "ownedBy"])
settings("a label that is turned off, no icon, and a size that grows with the edges", {
    "/ok/classes/Account/labelAttribute": {"value": None, "from": "Account"},
    "/ok/classes/Account/icon": {"value": None, "from": "Account"},
    "/ok/classes/Account/size": {"value": 7.0}},
    spec={**BASE, "styles": {"defaults": {"nodeSize": 7, "nodeSizeByDegree": {}}, "classes": {"Account": {"labelAttribute": "", "icon": "none"}}}},
    theme="arango", classes=["Account"], relationships=["transfersTo"])
OFF = {**BASE, "styles": {**BASE["styles"], "rules": [
    {"id": "late", "label": "Late", "scope": "node", "priority": 20, "when": {"property": "tier", "op": "=", "value": "1"}, "apply": {"size": 3}},
    {**BASE["styles"]["rules"][0], "enabled": False}]}}
settings("the rules in the order they run, with one that is off", {
    "/ok/rules/0/rule/id": "high-risk", "/ok/rules/0/rule/enabled": False, "/ok/rules/0/color": "#f87171", "/ok/rules/0/borderColor": "#f87171",
    "/ok/rules/1/rule/id": "late", "/ok/rules/1/color": None, "/ok/rules/2": None}, spec=OFF)
cases.append({"name": "resolve: a rule that is off does nothing", "op": "resolveVisualState",
              "expect": {"/ok/legend/rules": [], "/ok/diagnostics/missingPolicyAffectedCount": 0, "/ok/nodes/a/color": "#4e79a7"},
              "input": {"spec": OFF, "ontology": ONTOLOGY, "view": {"edges": [], "nodes": [
                  {"id": "a", "label": "A", "class": "Account", "attributes": {"riskScore": 0.9}}, {"id": "b", "label": "B", "class": "Account", "attributes": {}}]}}})
cases.append({"name": "validate: a rule that is off is checked, and off is true or false", "op": "validateSpec",
              "expect": {"/ok/errors/0/path": "/styles/rules/0/enabled", "/ok/errors/1": None},
              "input": {"ontology": ONTOLOGY, "spec": {**OFF, "styles": {"rules": [{**OFF["styles"]["rules"][0], "enabled": "no"}, OFF["styles"]["rules"][1]]}}}})
UNFINISHED = {**BASE, "styles": {**BASE["styles"], "rules": [
    {"id": "new", "label": "New", "scope": "node", "when": {"property": "tier", "op": "!=", "missing": {"policy": "hide"}}, "apply": {"size": 30}}]}}
cases.append({"name": "resolve: a rule without a value to compare with does nothing", "op": "resolveVisualState",
              "expect": {"/ok/legend/rules": [], "/ok/nodes/a/hidden": False, "/ok/nodes/b/hidden": False, "/ok/nodes/a/size": 10},
              "input": {"spec": UNFINISHED, "ontology": ONTOLOGY, "view": {"edges": [], "nodes": [
                  {"id": "a", "label": "A", "class": "Account", "attributes": {"tier": "1"}}, {"id": "b", "label": "B", "class": "Account", "attributes": {}}]}}})
NULL = {**UNFINISHED, "styles": {**UNFINISHED["styles"], "rules": [{**rule, "when": {**rule["when"], "value": None}} for rule in UNFINISHED["styles"]["rules"]]}}
cases.append({"name": "resolve: a value of null is no value to compare with", "op": "resolveVisualState",
              "expect": {"/ok/legend/rules": [], "/ok/nodes/a/hidden": False, "/ok/nodes/b/hidden": False, "/ok/nodes/a/size": 10},
              "input": {"spec": NULL, "ontology": ONTOLOGY, "view": {"edges": [], "nodes": [
                  {"id": "a", "label": "A", "class": "Account", "attributes": {"tier": "1"}}, {"id": "b", "label": "B", "class": "Account", "attributes": {}}]}}})
cases.append({"name": "validate: a condition without a value to compare with is said to do nothing", "op": "validateSpec",
              "expect": {"/ok/errors": [], "/ok/warnings/0/path": "/styles/rules/0/when/value", "/ok/warnings/1": None}, "input": {"ontology": ONTOLOGY, "spec": UNFINISHED}})


def terms(name, expect, **asked):
    cases.append({"name": f"terms: {name}", "op": "ruleTerms", "expect": expect, "input": {"ontology": TERMS, **asked}})


XSD_NAMES = {"opened": ["http://www.w3.org/2001/XMLSchema#date"], "active": ["xsd:boolean"], "score": ["xsd:positiveInteger", "http://www.w3.org/2001/XMLSchema#unsignedByte"], "either": ["xsd:int", "xsd:string"], "bare": []}
TERMS = {**ONTOLOGY, "properties": ONTOLOGY["properties"] + [
    {"iri": iri, "label": "", "kind": "datatype", "domain": ["Account"], "range": given} for iri, given in XSD_NAMES.items()] + [
    {"iri": "counted", "label": "Counted", "kind": "datatype", "domain": [], "range": ["xsd:string"], "semanticType": "number"}]}
terms("what a rule for a class can test, by the kind of its values", {
    "/ok/0/property": "active", "/ok/0/kind": "boolean", "/ok/0/label": "active", "/ok/1/property": "bare", "/ok/1/kind": "any", "/ok/2/property": "counted", "/ok/2/kind": "number",
    "/ok/3/property": "either", "/ok/3/kind": "any", "/ok/4/property": "opened", "/ok/4/kind": "text", "/ok/5/property": "riskScore", "/ok/5/kind": "number", "/ok/5/nullable": True,
    "/ok/6/property": "score", "/ok/6/kind": "number", "/ok/7": None}, classIri="VendorAccount")
terms("what a rule for any node or edge can test", {"/ok/7/property": "tier", "/ok/7/ops": ["=", "!=", "in", "isNull", "notNull"], "/ok/8": None})

ARROWS = {**BASE, "styles": {"relationships": {"transfersTo": {"arrow": "both"}, "ownedBy": {"arrow": "target"}, "heldAt": {"arrow": "none"}}}}
ENDS = {"nodes": [{"id": "a", "label": "A", "class": "Account"}, {"id": "b", "label": "B", "class": "Account"}],
        "edges": [{"id": f"e{i}", "source": "a", "target": "b", "property": of} for i, of in enumerate(["transfersTo", "ownedBy", "heldAt"])]}
cases.append({"name": "resolve: the ends of an edge that have a head", "op": "resolveVisualState",
              "expect": {"/ok/edges/e0/arrow": "both", "/ok/edges/e1/arrow": None, "/ok/edges/e2/arrow": "none"},
              "input": {"spec": ARROWS, "ontology": ONTOLOGY, "view": ENDS}})
cases.append({"name": "columns: the ends of an edge that have a head", "op": "resolveColumns",
              "input": {"spec": ARROWS, "ontology": ONTOLOGY, "view": ENDS}})
settings("an arrow at both ends, and the one that an edge has by itself", {
    "/ok/relationships/transfersTo/arrow": {"value": "both", "from": "transfersTo"}, "/ok/relationships/heldBy/arrow": {"value": "target"}},
    spec=ARROWS, relationships=["transfersTo", "heldBy"])

settings("an empty border is a shade of the color, whatever is set above", {
    "/ok/classes/CustomerAccount/borderColor": {"value": "#ff2e2e"}, "/ok/classes/Account/borderColor/from": "Account"},
    spec={**BASE, "styles": {"classes": {"Account": {"color": "#0000ff", "borderColor": "#0000ff"}, "CustomerAccount": {"color": "#ff0000", "borderColor": ""}}}},
    classes=["Account", "CustomerAccount"])
settings("a class in a class summary has the size that it has there", {"/ok/classes/Account/size": {"value": 18.0}},
         abstractionLevel="classSummary", classes=["Account"])

cases.append({"name": "unknown operation is an error, not a crash", "op": "nope", "input": {},
              "expect": {"/error": "unknown operation \"nope\""}})

out = Path(__file__).with_name("cases.json")
out.write_text(json.dumps(cases, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
print(f"{len(cases)} cases -> {out}")

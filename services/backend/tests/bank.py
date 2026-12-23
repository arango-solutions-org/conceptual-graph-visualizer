"""One bank stored two ways: account-taxonomy layouts #4 and #5.

#4 keeps every account in `accounts` and says which kind in a field. #5 has a collection per kind.
The database makes up the document keys, so the two share nothing but the business keys.
"""

from __future__ import annotations

from typing import Any

NS = "https://example.org/bank#"

_CONCEPTS = f"""
@prefix : <{NS}> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
@prefix phys: <https://arango.solutions/phys#> .
:Account a owl:Class ; phys:mappingStyle "UNION" ; owl:hasKey ( :accountId ) .
:CheckingAccount a owl:Class ; rdfs:label "Checking account" ; rdfs:subClassOf :Account .
:SavingsAccount a owl:Class ; rdfs:label "Savings account" ; rdfs:subClassOf :Account .
:Customer a owl:Class ; owl:hasKey ( :country :customerNo ) .
:accountId a owl:DatatypeProperty ; rdfs:domain :Account ; rdfs:range xsd:string .
:name a owl:DatatypeProperty ; rdfs:domain :Account ; rdfs:range xsd:string .
:riskScore a owl:DatatypeProperty ; rdfs:domain :Account ; rdfs:range xsd:decimal .
:tag a owl:DatatypeProperty ; rdfs:domain :Account ; rdfs:range xsd:string .
:country a owl:DatatypeProperty ; rdfs:domain :Customer ; rdfs:range xsd:string .
:customerNo a owl:DatatypeProperty ; rdfs:domain :Customer ; rdfs:range xsd:integer .
:fullName a owl:DatatypeProperty ; rdfs:domain :Customer ; rdfs:range xsd:string .
:hasCustomer a owl:ObjectProperty ; rdfs:label "Has customer" ;
    rdfs:domain :Account ; rdfs:range :Customer ; phys:edgeCollectionName "hasCustomer" .
:transfersTo a owl:ObjectProperty ;
    rdfs:domain :Account ; rdfs:range :Account ; phys:edgeCollectionName "transfersTo" .
"""

TURTLE = {
    "lpg": _CONCEPTS
    + """
:CheckingAccount phys:collectionName "accounts" ; phys:mappingStyle "LABEL" ;
    phys:typeField "type" ; phys:typeValue "checking" .
:SavingsAccount phys:collectionName "accounts" ; phys:mappingStyle "LABEL" ;
    phys:typeField "type" ; phys:typeValue "savings" .
:Customer phys:collectionName "customers" ; phys:mappingStyle "COLLECTION" .
""",
    "pg": _CONCEPTS
    + """
:CheckingAccount phys:collectionName "CheckingAccount" ; phys:mappingStyle "COLLECTION" .
:SavingsAccount phys:collectionName "SavingsAccount" ; phys:mappingStyle "COLLECTION" .
:Customer phys:collectionName "Customer" ; phys:mappingStyle "COLLECTION" .
""",
}

# Two customers share a number and not a country, so half a key would merge them.
CUSTOMERS = [("DE", 7, "Ada Lovelace"), ("FR", 7, 'Grace "G\\H" Hopper'), ("DE", 8, "Zoë\nKlein")]
ACCOUNTS: list[tuple[str, str, str, float | None, int]] = [
    ("A-0", "checking", "Household", 0.92, 0),
    ("A-1", "savings", "Rainy day", None, 0),
    ("A-2", "checking", "Shop", 0.2, 1),
    ("A-3", "savings", "Old", 0.5, 2),
]
TRANSFERS = [(0, 1), (1, 2), (2, 3), (3, 3)]


def store(db: Any, layout: str) -> None:
    """Writes the bank into an empty database."""

    def add(collection: str, body: dict[str, Any]) -> str:
        if not db.has_collection(collection):
            db.create_collection(collection, edge="_from" in body)
        return str(db.collection(collection).insert(body)["_id"])

    customers = [
        add(
            "customers" if layout == "lpg" else "Customer",
            {"country": country, "customerNo": number, "fullName": name},
        )
        for country, number, name in CUSTOMERS
    ]
    accounts = []
    for account_id, kind, name, risk, customer in ACCOUNTS:
        body: dict[str, Any] = {"accountId": account_id, "name": name, "tag": ["a", "b"]}
        if risk is not None:
            body["riskScore"] = risk
        if layout == "lpg":
            body["type"] = kind
        kept_in = "accounts" if layout == "lpg" else f"{kind.capitalize()}Account"
        accounts.append(add(kept_in, body))
        add("hasCustomer", {"_from": accounts[-1], "_to": customers[customer]})
    for source, target in TRANSFERS:
        add("transfersTo", {"_from": accounts[source], "_to": accounts[target]})

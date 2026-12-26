//! Reads the triple patterns out of a SPARQL SELECT.
//!
//! A federated answer comes with its query as text and nothing that says how its columns are
//! connected. This reads what such a query may hold: triples, OPTIONAL, and conditions, which are
//! passed over because the rows already meet them. Any other shape is refused by name: half a
//! pattern would draw a graph that the rows do not mean.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Number, Value};

const RDF: &str = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const XSD: &str = "http://www.w3.org/2001/XMLSchema#";
/// Deeper nesting is refused, so that no text can use up the stack.
const DEPTH: usize = 32;

#[derive(Debug, Clone, PartialEq)]
pub enum Node {
    Var(String),
    Iri(String),
    Blank(String),
    /// With the datatype the query gives it: `3`, `"3"` and `true` are three kinds of value.
    Literal(Value),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Triple {
    pub subject: Node,
    pub predicate: Node,
    pub object: Node,
    /// For a triple in an OPTIONAL: it holds for a row that binds one variable of each group.
    pub when: Vec<Vec<String>>,
}

#[derive(Debug, Default, PartialEq)]
pub struct Query {
    pub triples: Vec<Triple>,
    /// Predicates of what is not a plain triple, such as a path of several steps or a text search.
    pub skipped: BTreeSet<String>,
}

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Iri(String),
    Name(String, String),
    Var(String),
    Blank(String),
    Text(String),
    Number(String),
    Word(String),
    Lang,
    Typed,
    Mark(char),
}

fn is_name(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '-')
}

fn tokens(text: &str) -> Result<Vec<Token>, String> {
    let chars: Vec<char> = text.chars().collect();
    let at = |i: usize| chars.get(i).copied().unwrap_or('\0');
    let run = |from: usize, fits: &dyn Fn(char) -> bool| {
        (from..chars.len()).find(|i| !fits(chars[*i])).unwrap_or(chars.len())
    };
    let word = |from: usize, to: usize| chars[from..to].iter().collect::<String>();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        match c {
            _ if c.is_whitespace() => i += 1,
            '#' => i = run(i, &|c| c != '\n'),
            '<' => {
                let end =
                    run(i + 1, &|c| !c.is_whitespace() && !matches!(c, '<' | '>' | '"' | '{' | '}' | '|' | '^' | '`'));
                if at(end) == '>' {
                    out.push(Token::Iri(word(i + 1, end)));
                    i = end + 1;
                } else {
                    out.push(Token::Mark(c));
                    i += 1;
                }
            }
            '?' | '$' if is_name(at(i + 1)) => {
                let end = run(i + 1, &is_name);
                out.push(Token::Var(word(i + 1, end)));
                i = end;
            }
            '"' | '\'' => {
                let long = at(i + 1) == c && at(i + 2) == c;
                let quotes = if long { 3 } else { 1 };
                i += quotes;
                let mut read = String::new();
                loop {
                    if i >= chars.len() || (!long && chars[i] == '\n') {
                        return Err("a text without an end".to_string());
                    }
                    if chars[i] == c && (!long || (at(i + 1) == c && at(i + 2) == c)) {
                        break;
                    }
                    if chars[i] == '\\' {
                        i += 1;
                        let digits = match at(i) {
                            'u' => 4,
                            'U' => 8,
                            _ => 0,
                        };
                        read.push(match at(i) {
                            't' => '\t',
                            'n' => '\n',
                            'r' => '\r',
                            'b' => '\u{8}',
                            'f' => '\u{c}',
                            'u' | 'U' if i + digits < chars.len() => {
                                u32::from_str_radix(&word(i + 1, i + 1 + digits), 16)
                                    .ok()
                                    .and_then(char::from_u32)
                                    .ok_or("a text with an unknown escape")?
                            }
                            same @ ('"' | '\'' | '\\') => same,
                            _ => return Err("a text with an unknown escape".to_string()),
                        });
                        i += digits + 1;
                    } else {
                        read.push(chars[i]);
                        i += 1;
                    }
                }
                out.push(Token::Text(read));
                i += quotes;
            }
            '@' => {
                out.push(Token::Lang);
                i = run(i + 1, &is_name);
            }
            '^' if at(i + 1) == '^' => {
                out.push(Token::Typed);
                i += 2;
            }
            _ if c.is_ascii_digit()
                || (matches!(c, '+' | '-' | '.') && at(i + 1).is_ascii_digit())
                || (matches!(c, '+' | '-') && at(i + 1) == '.' && at(i + 2).is_ascii_digit()) =>
            {
                let start = i;
                i = run(i + 1, &|c| c.is_ascii_digit());
                if at(i) == '.' && at(i + 1).is_ascii_digit() {
                    i = run(i + 1, &|c| c.is_ascii_digit());
                }
                if matches!(at(i), 'e' | 'E') {
                    let sign = usize::from(matches!(at(i + 1), '+' | '-'));
                    if at(i + 1 + sign).is_ascii_digit() {
                        i = run(i + 1 + sign, &|c| c.is_ascii_digit());
                    }
                }
                out.push(Token::Number(word(start, i)));
            }
            _ if is_name(c) || c == ':' => {
                let end = run(i, &is_name);
                if at(end) != ':' {
                    out.push(Token::Word(word(i, end)));
                    i = end;
                    continue;
                }
                let prefix = word(i, end);
                let mut local = String::new();
                i = end + 1;
                loop {
                    if at(i) == '\\' && i + 1 < chars.len() {
                        local.push(chars[i + 1]);
                        i += 2;
                    } else if is_name(at(i)) || matches!(at(i), ':' | '%') {
                        local.push(chars[i]);
                        i += 1;
                    } else if at(i) == '.' {
                        // A dot belongs to the name only if more of the name follows.
                        let next = run(i, &|c| c == '.');
                        if !is_name(at(next)) && !matches!(at(next), ':' | '%') {
                            break;
                        }
                        local.push_str(&word(i, next));
                        i = next;
                    } else {
                        break;
                    }
                }
                out.push(if prefix == "_" { Token::Blank(local) } else { Token::Name(prefix, local) });
            }
            _ => {
                out.push(Token::Mark(c));
                i += 1;
            }
        }
    }
    Ok(out)
}

/// What stands in a predicate's place.
enum Verb {
    Plain(Node),
    /// `^p`: the same triple the other way round.
    Inverse(Node),
    /// A path of more than one step, by the properties in it.
    Path(Vec<String>),
}

/// What stands in a subject's or object's place.
enum Term {
    Node(Node),
    /// A list, as a text search takes.
    List,
}

struct Parser {
    tokens: Vec<Token>,
    at: usize,
    prefixes: BTreeMap<String, String>,
    query: Query,
    blanks: usize,
    depth: usize,
}

impl Parser {
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.at)
    }

    fn next(&mut self) -> Result<Token, String> {
        self.at += 1;
        self.tokens.get(self.at - 1).cloned().ok_or_else(|| "a query without an end".to_string())
    }

    fn mark(&mut self, mark: char) -> bool {
        let found = self.peek() == Some(&Token::Mark(mark));
        self.at += usize::from(found);
        found
    }

    fn expect(&mut self, mark: char) -> Result<(), String> {
        if self.mark(mark) {
            return Ok(());
        }
        Err(format!("something else than {mark:?}"))
    }

    fn word(&mut self, word: &str) -> bool {
        let found = matches!(self.peek(), Some(Token::Word(w)) if w.eq_ignore_ascii_case(word));
        self.at += usize::from(found);
        found
    }

    fn deeper(&mut self) -> Result<(), String> {
        self.depth += 1;
        if self.depth > DEPTH {
            return Err("too many levels".to_string());
        }
        Ok(())
    }

    fn iri(&self, prefix: &str, local: &str) -> Result<String, String> {
        let base = self.prefixes.get(prefix).ok_or_else(|| format!("the undeclared prefix {prefix:?}"))?;
        Ok(format!("{base}{local}"))
    }

    /// Passes over `( ... )` or `{ ... }`, whatever is in it.
    fn skip(&mut self, open: char, close: char) -> Result<(), String> {
        self.expect(open)?;
        let mut level = 1;
        while level > 0 {
            match self.next()? {
                Token::Mark(c) if c == open => level += 1,
                Token::Mark(c) if c == close => level -= 1,
                _ => {}
            }
        }
        Ok(())
    }

    fn select(mut self) -> Result<Query, String> {
        loop {
            if self.word("PREFIX") {
                let (Token::Name(prefix, _), Token::Iri(iri)) = (self.next()?, self.next()?) else {
                    return Err("a PREFIX that names no IRI".to_string());
                };
                self.prefixes.insert(prefix, iri);
            } else if self.word("BASE") {
                self.next()?;
            } else {
                break;
            }
        }
        if !self.word("SELECT") {
            return Err("something else than SELECT".to_string());
        }
        while self.peek() != Some(&Token::Mark('{')) {
            self.next()?;
        }
        self.group()?;
        Ok(self.query)
    }

    fn group(&mut self) -> Result<(), String> {
        self.deeper()?;
        self.expect('{')?;
        loop {
            if self.mark('}') {
                break;
            }
            if self.mark('.') {
                continue;
            }
            if self.peek() == Some(&Token::Mark('{')) {
                self.group()?;
                if self.word("UNION") {
                    return Err("UNION".to_string());
                }
            } else if self.word("OPTIONAL") {
                self.optional()?;
            } else if self.word("FILTER") {
                self.filter()?;
            } else if self.word("MINUS") {
                self.skip('{', '}')?;
            } else if self.word("BIND") {
                self.skip('(', ')')?;
            } else if self.word("VALUES") {
                while self.peek() != Some(&Token::Mark('{')) {
                    self.next()?;
                }
                self.skip('{', '}')?;
            } else if let Some(Token::Word(word)) = self.peek() {
                let word = word.to_uppercase();
                if !matches!(word.as_str(), "TRUE" | "FALSE") {
                    return Err(if word == "SELECT" { "a query within the query".to_string() } else { word });
                }
                return Err("a value as a subject".to_string());
            } else {
                self.triples()?;
            }
        }
        self.depth -= 1;
        Ok(())
    }

    fn filter(&mut self) -> Result<(), String> {
        let negated = self.word("NOT");
        if self.word("EXISTS") || negated {
            return self.skip('{', '}');
        }
        // `FILTER(...)`, or a function's name before it.
        if self.peek() != Some(&Token::Mark('(')) {
            self.next()?;
        }
        self.skip('(', ')')
    }

    /// Its triples hold for the rows in which one of the variables that only it binds has a value.
    fn optional(&mut self) -> Result<(), String> {
        let from = self.query.triples.len();
        let before = variables(&self.query.triples);
        self.group()?;
        let own: Vec<String> = variables(&self.query.triples[from..]).difference(&before).cloned().collect();
        for triple in &mut self.query.triples[from..] {
            triple.when.push(own.clone());
        }
        Ok(())
    }

    fn triples(&mut self) -> Result<(), String> {
        let from_brackets = self.peek() == Some(&Token::Mark('['));
        let subject = self.term()?;
        // `[ :p ?x ] .` says it all within the brackets.
        if from_brackets && matches!(self.peek(), Some(Token::Mark('.' | '}'))) {
            return Ok(());
        }
        self.properties(&subject)
    }

    /// `verb object, object ; verb object`, up to what ends it.
    fn properties(&mut self, subject: &Term) -> Result<(), String> {
        loop {
            let verb = self.verb()?;
            loop {
                let object = self.term()?;
                self.add(subject, &verb, object);
                if !self.mark(',') {
                    break;
                }
            }
            let mut more = false;
            while self.mark(';') {
                more = true;
            }
            if !more || matches!(self.peek(), None | Some(Token::Mark('.' | '}' | ']'))) {
                return Ok(());
            }
        }
    }

    fn add(&mut self, subject: &Term, verb: &Verb, object: Term) {
        let (predicate, inverse) = match verb {
            Verb::Plain(node) => (node, false),
            Verb::Inverse(node) => (node, true),
            Verb::Path(steps) => {
                self.query.skipped.extend(steps.iter().cloned());
                return;
            }
        };
        let (Term::Node(subject), Term::Node(object)) = (subject, object) else {
            if let Node::Iri(iri) = predicate {
                self.query.skipped.insert(iri.clone());
            }
            return;
        };
        let (subject, object) = if inverse { (object, subject.clone()) } else { (subject.clone(), object) };
        self.query.triples.push(Triple { subject, predicate: predicate.clone(), object, when: Vec::new() });
    }

    fn verb(&mut self) -> Result<Verb, String> {
        let inverse = self.mark('^');
        let mut steps = Vec::new();
        let mut plain = true;
        let mut level = 0;
        // A path runs until a step is followed by something that does not continue it.
        loop {
            match self.next()? {
                Token::Mark('(') => {
                    level += 1;
                    plain = false;
                    continue;
                }
                Token::Mark('^' | '!') => {
                    plain = false;
                    continue;
                }
                Token::Var(name) if steps.is_empty() && plain && !inverse => return Ok(Verb::Plain(Node::Var(name))),
                Token::Iri(iri) => steps.push(iri),
                Token::Name(prefix, local) => steps.push(self.iri(&prefix, &local)?),
                Token::Word(a) if a == "a" => steps.push(format!("{RDF}type")),
                _ => return Err("a triple without a property".to_string()),
            }
            loop {
                if self.mark('*') || self.mark('+') || self.mark('?') {
                    plain = false;
                } else if level > 0 && self.mark(')') {
                    level -= 1;
                } else {
                    break;
                }
            }
            if self.mark('/') || self.mark('|') {
                plain = false;
            } else if level > 0 {
                return Err("a path without an end".to_string());
            } else {
                break;
            }
        }
        if !plain {
            return Ok(Verb::Path(steps));
        }
        let node = Node::Iri(steps.remove(0));
        Ok(if inverse { Verb::Inverse(node) } else { Verb::Plain(node) })
    }

    fn term(&mut self) -> Result<Term, String> {
        Ok(Term::Node(match self.next()? {
            Token::Var(name) => Node::Var(name),
            Token::Iri(iri) => Node::Iri(iri),
            Token::Name(prefix, local) => Node::Iri(self.iri(&prefix, &local)?),
            Token::Blank(name) => Node::Blank(name),
            Token::Number(text) => Node::Literal(number(&text)),
            Token::Text(text) => {
                if self.peek() == Some(&Token::Lang) {
                    self.at += 1;
                    Node::Literal(Value::String(text))
                } else if self.peek() == Some(&Token::Typed) {
                    self.at += 1;
                    let datatype = match self.next()? {
                        Token::Iri(iri) => iri,
                        Token::Name(prefix, local) => self.iri(&prefix, &local)?,
                        _ => return Err("a value without a datatype".to_string()),
                    };
                    Node::Literal(typed(text, &datatype))
                } else {
                    Node::Literal(Value::String(text))
                }
            }
            Token::Word(word) if word.eq_ignore_ascii_case("true") => Node::Literal(Value::Bool(true)),
            Token::Word(word) if word.eq_ignore_ascii_case("false") => Node::Literal(Value::Bool(false)),
            Token::Mark('[') => {
                self.blanks += 1;
                // A space, which no name in a query can hold.
                let node = Node::Blank(format!("[] {}", self.blanks));
                if !self.mark(']') {
                    self.deeper()?;
                    self.properties(&Term::Node(node.clone()))?;
                    self.expect(']')?;
                    self.depth -= 1;
                }
                node
            }
            Token::Mark('(') => {
                self.at -= 1;
                self.skip('(', ')')?;
                return Ok(Term::List);
            }
            _ => return Err("a triple without a subject or an object".to_string()),
        }))
    }
}

/// JSON has no `+3`, `.5` or `007`, so a number in such a form is read as one first.
fn number(text: &str) -> Value {
    if let Ok(whole) = text.parse::<i64>() {
        return Value::from(whole);
    }
    let read = serde_json::from_str::<Number>(text).ok();
    let read = read.or_else(|| text.parse().ok().and_then(Number::from_f64));
    read.map_or_else(|| Value::String(text.to_string()), Value::Number)
}

fn typed(text: String, datatype: &str) -> Value {
    match datatype.strip_prefix(XSD) {
        Some("boolean") if matches!(text.as_str(), "true" | "1") => Value::Bool(true),
        Some("boolean") if matches!(text.as_str(), "false" | "0") => Value::Bool(false),
        Some("integer" | "int" | "long" | "short" | "decimal" | "double" | "float" | "nonNegativeInteger") => {
            number(&text)
        }
        _ => Value::String(text),
    }
}

fn variables(triples: &[Triple]) -> BTreeSet<String> {
    let nodes = triples.iter().flat_map(|t| [&t.subject, &t.predicate, &t.object]);
    nodes
        .filter_map(|node| match node {
            Node::Var(name) => Some(name.clone()),
            _ => None,
        })
        .collect()
}

/// The patterns of a SELECT, or what in it cannot be read as patterns.
pub fn read(text: &str) -> Result<Query, String> {
    let parser = Parser {
        tokens: tokens(text)?,
        at: 0,
        prefixes: BTreeMap::new(),
        query: Query::default(),
        blanks: 0,
        depth: 0,
    };
    parser.select()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn show(node: &Node) -> String {
        match node {
            Node::Var(name) => format!("?{name}"),
            Node::Iri(iri) => iri.rsplit(['#', '/']).next().unwrap().to_string(),
            Node::Blank(name) => format!("_:{name}"),
            Node::Literal(value) => value.to_string(),
        }
    }

    fn lines(body: &str) -> Vec<String> {
        let query = read(&format!("PREFIX c: <urn:x#> PREFIX xsd: <{XSD}> SELECT * WHERE {{ {body} }}")).unwrap();
        let line = |t: &Triple| {
            let when: String = t.when.iter().map(|group| format!(" if {}", group.join("|"))).collect();
            format!("{} {} {}{when}", show(&t.subject), show(&t.predicate), show(&t.object))
        };
        query.triples.iter().map(line).collect()
    }

    #[test]
    fn triples_in_every_short_form() {
        assert_eq!(
            lines("?a a c:Account ; c:name ?n , \"x\"@en ;; . ?b ^c:of $a . # c:no ?no\n <urn:y#z> c:p.q ?v."),
            ["?a type urn:x#Account", "?a name ?n", "?a name \"x\"", "?a of ?b", "z p.q ?v"]
                .map(|line| line.replace("urn:x#", ""))
        );
        assert_eq!(
            lines("?b c:path [ c:from ?a ; c:distance ?d ] . [] c:p _:q . [ c:r 1 ] ."),
            ["_:[] 1 from ?a", "_:[] 1 distance ?d", "?b path _:[] 1", "_:[] 2 p _:q", "_:[] 3 r 1"]
        );
    }

    #[test]
    fn values_keep_their_datatype() {
        let values = "1, -2.50, +3, .5, 1e3, true, \"1\", '''it's\nso''', \"a\\u00e9\\\"\", \"7\"^^xsd:integer, \"2026-01-01\"^^xsd:date, \"1\"^^xsd:boolean";
        let query = read(&format!("PREFIX c: <u#> PREFIX xsd: <{XSD}> SELECT ?a {{ ?a c:v {values} }}")).unwrap();
        let read: Vec<Value> = query
            .triples
            .into_iter()
            .map(|t| match t.object {
                Node::Literal(value) => value,
                other => panic!("{other:?}"),
            })
            .collect();
        assert_eq!(json!(read), json!([1, -2.5, 3, 0.5, 1000.0, true, "1", "it's\nso", "aé\"", 7, "2026-01-01", true]));
    }

    #[test]
    fn conditions_are_passed_over_and_an_optional_says_when_it_holds() {
        assert_eq!(
            lines(
                "?a c:n ?n FILTER(?n < 3 && ?n > \")\" || ?n = <urn:)>) FILTER regex(?n, \"}\") \
                 FILTER NOT EXISTS { ?o c:of ?a } MINUS { ?a c:gone true } BIND(1 AS ?one) VALUES (?n) { (1) } \
                 OPTIONAL { ?a c:x ?x ; c:y ?y OPTIONAL { ?x c:z ?z } } OPTIONAL { ?a c:flag true } { ?a c:in ?in }"
            ),
            [
                "?a n ?n",
                "?a x ?x if x|y|z",
                "?a y ?y if x|y|z",
                "?x z ?z if z if x|y|z",
                "?a flag true if ",
                "?a in ?in"
            ]
        );
    }

    #[test]
    fn what_is_not_a_plain_triple_is_named() {
        let query = read(
            "PREFIX c: <u#> SELECT * { ?a c:p+ ?b ; (c:q/^c:r)|c:s ?d ; !c:t ?e . \
             (?ch ?score) c:matches (c:text \"x\") . ?a c:n ?n }",
        )
        .unwrap();
        assert_eq!(query.triples.len(), 1);
        assert_eq!(query.skipped.into_iter().collect::<Vec<_>>(), ["u#matches", "u#p", "u#q", "u#r", "u#s", "u#t"]);
    }

    #[test]
    fn other_shapes_are_refused_by_name() {
        let refused = |text: &str| read(text).unwrap_err();
        assert_eq!(refused("SELECT * { { ?a ?b ?c } UNION { ?d ?e ?f } }"), "UNION");
        assert_eq!(refused("SELECT * { { SELECT ?a { ?a ?b ?c } } }"), "a query within the query");
        assert_eq!(refused("SELECT * { GRAPH ?g { ?a ?b ?c } }"), "GRAPH");
        assert_eq!(refused("SELECT * { ?a c:x ?b }"), "the undeclared prefix \"c\"");
        assert_eq!(refused("ASK { ?a ?b ?c }"), "something else than SELECT");
        for deep in ["{", "[ <u:p> "] {
            assert!(!refused(&format!("SELECT * {{ ?a <u:p> {}", deep.repeat(100_000))).is_empty());
        }
        assert_eq!(refused(&format!("SELECT * {}", "{".repeat(100_000))), "too many levels");
        // Cut anywhere, it is refused or read, and never loops or panics.
        let whole =
            "PREFIX c: <u#> SELECT ?a { ?a c:p [ c:q \"\\u00e9\" ] ; (c:r/c:s)* 1.5e3 . OPTIONAL { ?a c:t '''x''' } }";
        for (end, _) in whole.char_indices() {
            let _ = read(&whole[..end]);
        }
    }
}

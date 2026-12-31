//! Reads the triple patterns out of a SPARQL SELECT.
//!
//! A federated answer comes with its query as text and nothing that says how its columns are
//! connected. This reads what such a query may hold: triples, OPTIONAL, and conditions, which are
//! passed over because the rows already meet them. Any other shape is refused by name: half a
//! pattern would draw a graph that the rows do not mean.

use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;

use serde::Serialize;
use serde_json::{Number, Value};

use crate::identity::is_too_large;

const RDF: &str = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const XSD: &str = "http://www.w3.org/2001/XMLSchema#";
const AGGREGATES: [&str; 7] = ["COUNT", "SUM", "MIN", "MAX", "AVG", "SAMPLE", "GROUP_CONCAT"];
/// Deeper nesting is refused, so that no text can use up the stack.
const DEPTH: usize = 32;

/// Variables of which a row binds one if what they stand for holds. All that an OPTIONAL says shares
/// one list: with a copy each, a query would take memory by the square of its length.
pub type Group = Rc<[String]>;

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
    pub when: Vec<Group>,
}

#[derive(Debug, Default, PartialEq)]
pub struct Query {
    pub triples: Vec<Triple>,
    /// Predicates of what is not a plain triple, such as a path of several steps or a text search.
    pub skipped: BTreeSet<String>,
    /// The columns it asks for, or nothing for `*`.
    pub selected: Option<BTreeSet<String>>,
    /// Variables that a condition makes the same.
    pub equal: Vec<Equal>,
    /// Whether its rows are groups or counts, which one more column would change.
    pub grouped: bool,
    /// Where in the text, by its characters, a further column goes.
    columns_end: usize,
    /// From where to where in the text it asks for distinct rows.
    distinct: Option<(usize, usize)>,
    /// Whether it asks for a part of its rows only.
    limited: bool,
    statements: Vec<Statement>,
}

/// What a query says of one subject.
#[derive(Debug, PartialEq)]
struct Statement {
    /// Where in the text it starts, and where the group that it is in ends.
    start: usize,
    end: usize,
    /// How many OPTIONALs it is within.
    within: usize,
    names: BTreeSet<String>,
}

/// How a query gets more columns.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum More {
    /// With more columns other rows are distinct, and a source may be unable to compare the new ones, so
    /// all rows are asked for. A triple stands beside what the query says of its variable.
    AllRows,
    /// The rows stay the ones of the query. A triple is in an OPTIONAL of its own.
    SameRows,
}

impl Query {
    /// Whether a column that tells its rows apart would make it give others.
    pub fn counts_rows(&self) -> bool {
        self.limited && self.distinct.is_some()
    }

    /// The query with these columns, and with these triples of a variable in the group that speaks of
    /// it, where possible outside an OPTIONAL.
    pub fn with(&self, text: &str, columns: &[String], triples: &[(String, String)], how: More) -> String {
        let mut added: BTreeMap<usize, String> = BTreeMap::new();
        if self.selected.is_some() {
            added.insert(self.columns_end, columns.iter().map(|name| format!("?{name} ")).collect());
        }
        for (variable, triple) in triples {
            let about = self.statements.iter().filter(|statement| statement.names.contains(variable));
            if let Some(statement) = about.min_by_key(|statement| statement.within) {
                let (at, triple) = match how {
                    More::AllRows => (statement.start, triple.clone()),
                    // Once the variable has its value, or it would give it one.
                    More::SameRows => (statement.end, format!("OPTIONAL {{ {triple}}} ")),
                };
                added.entry(at).or_default().push_str(&triple);
            }
        }
        let more = how == More::AllRows && (!columns.is_empty() || !triples.is_empty());
        let distinct = self.distinct.filter(|_| more).unwrap_or_default();
        let mut out = String::new();
        for (i, c) in text.chars().enumerate() {
            if (distinct.0..distinct.1).contains(&i) {
                continue;
            }
            if let Some(more) = added.get(&i) {
                out.push_str(more);
            }
            out.push(c);
        }
        out
    }

    /// Every variable of the query, selected or not.
    pub fn names(&self) -> BTreeSet<&str> {
        let nodes = self.triples.iter().flat_map(|t| [&t.subject, &t.predicate, &t.object]);
        let named = nodes.filter_map(|node| match node {
            Node::Var(name) => Some(name.as_str()),
            _ => None,
        });
        let equal = self.equal.iter().flat_map(|e| [e.left.as_str(), e.right.as_str()]);
        let within =
            self.statements.iter().flat_map(|statement| &statement.names).chain(self.selected.iter().flatten());
        named.chain(equal).chain(within.map(String::as_str)).collect()
    }
}

/// `FILTER(?left = ?right)`, or `BIND(?left AS ?right)`.
#[derive(Debug, Clone, PartialEq)]
pub struct Equal {
    pub left: String,
    pub right: String,
    /// As for a [`Triple`].
    pub when: Vec<Group>,
}

/// An OPTIONAL, by what was read within it: from and up to which triple, equality and variable.
struct Part {
    triples: (usize, usize),
    equal: (usize, usize),
    uses: (usize, usize),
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
    Comment,
}

fn is_name(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '-')
}

/// The parts of a query without its comments, each with the character it starts at.
fn tokens(text: &str) -> Result<Vec<(Token, usize)>, String> {
    let mut parts = Vec::new();
    scan(text, &mut parts)?;
    Ok(parts.into_iter().filter(|(token, ..)| *token != Token::Comment).map(|(token, from, _)| (token, from)).collect())
}

/// Reads the parts of a text, each with the character it starts at and the one after it. An error
/// leaves those before it.
fn scan(text: &str, out: &mut Vec<(Token, usize, usize)>) -> Result<(), String> {
    let chars: Vec<char> = text.chars().collect();
    let at = |i: usize| chars.get(i).copied().unwrap_or('\0');
    let run = |from: usize, fits: &dyn Fn(char) -> bool| {
        (from..chars.len()).find(|i| !fits(chars[*i])).unwrap_or(chars.len())
    };
    let word = |from: usize, to: usize| chars[from..to].iter().collect::<String>();
    let mut i = 0;
    let close = |out: &mut Vec<(Token, usize, usize)>, at: usize| {
        if let Some((.., end @ 0)) = out.last_mut() {
            *end = at;
        }
    };
    while i < chars.len() {
        // Where one part is read, the one before it has ended.
        close(out, i);
        let c = chars[i];
        let begin = i;
        match c {
            _ if c.is_whitespace() => i += 1,
            '#' => {
                out.push((Token::Comment, begin, 0));
                i = run(i, &|c| c != '\n');
            }
            '<' => {
                let end =
                    run(i + 1, &|c| !c.is_whitespace() && !matches!(c, '<' | '>' | '"' | '{' | '}' | '|' | '^' | '`'));
                if at(end) == '>' {
                    out.push((Token::Iri(word(i + 1, end)), begin, 0));
                    i = end + 1;
                } else {
                    out.push((Token::Mark(c), begin, 0));
                    i += 1;
                }
            }
            '?' | '$' if is_name(at(i + 1)) => {
                let end = run(i + 1, &is_name);
                out.push((Token::Var(word(i + 1, end)), begin, 0));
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
                out.push((Token::Text(read), begin, 0));
                i += quotes;
            }
            '@' => {
                out.push((Token::Lang, begin, 0));
                i = run(i + 1, &is_name);
            }
            '^' if at(i + 1) == '^' => {
                out.push((Token::Typed, begin, 0));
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
                out.push((Token::Number(word(start, i)), begin, 0));
            }
            _ if is_name(c) || c == ':' => {
                let end = run(i, &is_name);
                if at(end) != ':' {
                    out.push((Token::Word(word(i, end)), begin, 0));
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
                out.push((if prefix == "_" { Token::Blank(local) } else { Token::Name(prefix, local) }, begin, 0));
            }
            _ => {
                out.push((Token::Mark(c), begin, 0));
                i += 1;
            }
        }
    }
    close(out, i);
    Ok(())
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
    /// Where each of them starts.
    starts: Vec<usize>,
    at: usize,
    prefixes: BTreeMap<String, String>,
    query: Query,
    /// Each variable that something may give a value, as often as it is read.
    uses: Vec<String>,
    /// Inner ones before those around them.
    parts: Vec<Part>,
    blanks: usize,
    depth: usize,
    /// How many OPTIONALs this is within.
    optionals: usize,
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
                return Err("BASE".to_string());
            } else {
                break;
            }
        }
        if !self.word("SELECT") {
            return Err("something else than SELECT".to_string());
        }
        let from = self.at;
        if self.word("DISTINCT") || self.word("REDUCED") {
            self.query.distinct = self.starts.get(self.at).map(|to| (self.starts[from], *to));
        }
        self.query.selected = self.columns()?;
        self.group()?;
        let grouped = |token: &Token| matches!(token, Token::Word(w) if w.eq_ignore_ascii_case("GROUP") || w.eq_ignore_ascii_case("HAVING"));
        self.query.grouped |= self.tokens[self.at..].iter().any(grouped);
        let limited = |token: &Token| matches!(token, Token::Word(w) if w.eq_ignore_ascii_case("LIMIT") || w.eq_ignore_ascii_case("OFFSET"));
        self.query.limited = self.tokens[self.at..].iter().any(limited);
        self.conditions();
        Ok(self.query)
    }

    /// `?a (COUNT(?b) AS ?n)` or `*`, up to the pattern.
    fn columns(&mut self) -> Result<Option<BTreeSet<String>>, String> {
        let from = self.at;
        let mut columns = BTreeSet::new();
        let mut all = false;
        let mut level = 0;
        let mut named = false;
        let mut end = None;
        while self.peek() != Some(&Token::Mark('{')) {
            let token = self.next()?;
            match &token {
                Token::Word(w) if level == 0 && ["WHERE", "FROM"].iter().any(|own| w.eq_ignore_ascii_case(own)) => {
                    end = end.or(Some(self.at - 1));
                }
                Token::Word(w) if AGGREGATES.iter().any(|own| w.eq_ignore_ascii_case(own)) => {
                    self.query.grouped = true;
                }
                Token::Mark('(') => level += 1,
                Token::Mark(')') => level -= 1,
                Token::Mark('*') if level == 0 => all = true,
                Token::Var(name) if level == 0 || (level == 1 && named) => {
                    columns.insert(name.clone());
                }
                _ => {}
            }
            named = matches!(&token, Token::Word(word) if word.eq_ignore_ascii_case("AS"));
        }
        self.query.columns_end = self.starts[end.unwrap_or(self.at)];
        for part in self.tokens[from..self.at].windows(5) {
            if let [Token::Mark('('), Token::Var(left), Token::Word(_), Token::Var(right), Token::Mark(')')] = part {
                self.query.equal.push(Equal { left: left.clone(), right: right.clone(), when: Vec::new() });
            }
        }
        Ok((!all).then_some(columns))
    }

    /// What is in an OPTIONAL holds for the rows in which one of the variables that only it can give
    /// a value has one. If there is none, no row tells.
    fn conditions(&mut self) {
        let mut total: BTreeMap<&str, usize> = BTreeMap::new();
        for name in &self.uses {
            *total.entry(name).or_default() += 1;
        }
        for part in &self.parts {
            let mut within: BTreeMap<&str, usize> = BTreeMap::new();
            for name in &self.uses[part.uses.0..part.uses.1] {
                *within.entry(name).or_default() += 1;
            }
            let own: Group =
                within.iter().filter(|(name, n)| total[*name] == **n).map(|(name, _)| name.to_string()).collect();
            for triple in &mut self.query.triples[part.triples.0..part.triples.1] {
                triple.when.push(own.clone());
            }
            for equal in &mut self.query.equal[part.equal.0..part.equal.1] {
                equal.when.push(own.clone());
            }
        }
    }

    /// Notes the variables from a place in the text up to here as ones that get a value.
    fn note(&mut self, from: usize) {
        let vars = self.tokens[from..self.at].iter().filter_map(|token| match token {
            Token::Var(name) => Some(name.clone()),
            _ => None,
        });
        self.uses.extend(vars);
    }

    fn group(&mut self) -> Result<(), String> {
        self.deeper()?;
        self.expect('{')?;
        let from = self.query.statements.len();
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
                let from = self.at;
                self.skip('(', ')')?;
                let to = self.at;
                if let [_, Token::Var(left), Token::Word(_), Token::Var(right), _] = &self.tokens[from..to] {
                    self.query.equal.push(Equal { left: left.clone(), right: right.clone(), when: Vec::new() });
                }
                // Only what is named last gets a value.
                self.note(to.saturating_sub(2));
            } else if self.word("VALUES") {
                let from = self.at;
                while self.peek() != Some(&Token::Mark('{')) {
                    self.next()?;
                }
                self.note(from);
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
        let end = self.starts[self.at - 1];
        for statement in &mut self.query.statements[from..] {
            // The group closest to it closes first.
            if statement.end == 0 {
                statement.end = end;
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
            let same = self.word("sameTerm");
            if !same {
                self.next()?;
            }
            let from = self.at;
            self.skip('(', ')')?;
            if let (true, [_, Token::Var(left), Token::Mark(','), Token::Var(right), _]) =
                (same, &self.tokens[from..self.at])
            {
                self.query.equal.push(Equal { left: left.clone(), right: right.clone(), when: Vec::new() });
            }
            return Ok(());
        }
        let from = self.at;
        self.skip('(', ')')?;
        let found = equalities(&self.tokens[from..self.at]);
        self.query.equal.extend(found);
        Ok(())
    }

    fn optional(&mut self) -> Result<(), String> {
        let sizes = |parser: &Self| (parser.query.triples.len(), parser.query.equal.len(), parser.uses.len());
        let from = sizes(self);
        self.optionals += 1;
        self.group()?;
        self.optionals -= 1;
        let to = sizes(self);
        self.parts.push(Part { triples: (from.0, to.0), equal: (from.1, to.1), uses: (from.2, to.2) });
        Ok(())
    }

    fn triples(&mut self) -> Result<(), String> {
        let from = self.at;
        self.statement()?;
        let uses = self.uses.len();
        self.note(from);
        let names = self.uses[uses..].iter().cloned().collect();
        self.query.statements.push(Statement { start: self.starts[from], end: 0, within: self.optionals, names });
        Ok(())
    }

    fn statement(&mut self) -> Result<(), String> {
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

/// JSON has no `+3`, `.5` or `007`, so a number in such a form is read as one first. A whole number too
/// large to be read without a loss stays the text it is.
fn number(text: &str) -> Value {
    if is_too_large(text) {
        return Value::String(text.trim_start_matches('+').to_string());
    }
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
        Some(name) if crate::ontology::is_number(name) => number(&text),
        _ => Value::String(text),
    }
}

/// The `?a = ?b` that must be true for a condition in brackets to be. None if it has an `||`.
fn equalities(condition: &[Token]) -> Vec<Equal> {
    let mut open = vec![condition];
    let mut found = Vec::new();
    while let Some(tokens) = open.pop() {
        if let [Token::Var(left), Token::Mark('='), Token::Var(right)] = tokens {
            found.push(Equal { left: left.clone(), right: right.clone(), when: Vec::new() });
            continue;
        }
        let mut level = 0;
        let mut start = 0;
        let mut parts = Vec::new();
        let mut either = false;
        for (i, token) in tokens.iter().enumerate() {
            match token {
                Token::Mark('(') => level += 1,
                Token::Mark(')') => level -= 1,
                Token::Mark('|') if level == 0 => either = true,
                Token::Mark('&') if level == 0 => {
                    parts.push(&tokens[start..i]);
                    start = i + 1;
                }
                _ => {}
            }
        }
        if either {
            continue;
        }
        if start > 0 {
            parts.push(&tokens[start..]);
            open.extend(parts);
        } else if let [Token::Mark('('), inner @ .., Token::Mark(')')] = tokens {
            open.push(inner);
        }
    }
    found.sort_by(|a, b| (&a.left, &a.right).cmp(&(&b.left, &b.right)));
    found
}

/// The patterns of a SELECT, or what in it cannot be read as patterns.
pub fn read(text: &str) -> Result<Query, String> {
    let (tokens, starts) = tokens(text)?.into_iter().unzip();
    let parser = Parser {
        tokens,
        starts,
        at: 0,
        prefixes: BTreeMap::new(),
        query: Query::default(),
        uses: Vec::new(),
        parts: Vec::new(),
        blanks: 0,
        depth: 0,
        optionals: 0,
    };
    parser.select()
}

/// Prefixes that everybody writes.
const KNOWN: [(&str, &str); 7] = [
    ("owl", "http://www.w3.org/2002/07/owl#"),
    ("rdf", RDF),
    ("rdfs", "http://www.w3.org/2000/01/rdf-schema#"),
    ("sh", "http://www.w3.org/ns/shacl#"),
    ("skos", "http://www.w3.org/2004/02/skos/core#"),
    ("schema", "https://schema.org/"),
    ("xsd", XSD),
];

/// A query as it is shown: its text, which its parts add up to.
#[derive(Debug, Serialize)]
pub struct Shown {
    text: String,
    parts: Vec<Shade>,
}

#[derive(Debug, Serialize)]
pub struct Shade {
    text: String,
    /// `keyword`, `variable`, `name`, `value` or `comment`. Nothing for the rest.
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<&'static str>,
}

fn kind_of(token: &Token) -> Option<&'static str> {
    match token {
        Token::Word(_) => Some("keyword"),
        Token::Var(_) => Some("variable"),
        Token::Iri(_) | Token::Name(..) | Token::Blank(_) => Some("name"),
        Token::Text(_) | Token::Number(_) | Token::Lang | Token::Typed => Some("value"),
        Token::Comment => Some("comment"),
        Token::Mark(_) => None,
    }
}

/// The namespace of an IRI and its name there, if that can be written after a prefix as it is.
fn split(iri: &str) -> Option<(&str, &str)> {
    let at = iri.rfind(['#', '/'])? + 1;
    let (space, name) = iri.split_at(at);
    let plain = name.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'));
    (plain && space.contains(':') && !space.ends_with("://")).then_some((space, name))
}

/// A prefix for a namespace: the last word of its path that says something, or of its host.
fn prefix_for(space: &str) -> String {
    let rest = space.split_once("://").map_or(space, |(_, rest)| rest);
    let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
    let version = |word: &str| word.strip_prefix('v').is_some_and(|n| n.chars().all(|c| c.is_ascii_digit()));
    let begins = |word: &str| word.starts_with(|c: char| c.is_ascii_alphabetic());
    let of_path =
        path.split(|c: char| !c.is_ascii_alphanumeric()).rfind(|word| word.len() > 1 && begins(word) && !version(word));
    // Of a host, the name before its ending.
    let of_host = || {
        let mut labels = host.split(|c: char| !c.is_ascii_alphanumeric()).rev().filter(|word| begins(word));
        let ending = labels.next();
        labels.next().or(ending)
    };
    of_path.or_else(of_host).unwrap_or("ns").to_ascii_lowercase()
}

/// A query for a reader: what each part of its text is, and with `shorten` its IRIs behind prefixes,
/// which it then declares. It asks for the same. A text that cannot be read to its end is given as
/// it is, with what could be read marked.
pub fn for_reader(text: &str, shorten: bool) -> Shown {
    let chars: Vec<char> = text.chars().collect();
    let word = |from: usize, to: usize| chars[from..to].iter().collect::<String>();
    let mut tokens = Vec::new();
    let whole = scan(text, &mut tokens).is_ok();
    // One that the error left without an end.
    tokens.retain(|(.., end)| *end > 0);

    let mut spaces: BTreeMap<String, String> = BTreeMap::new();
    let mut prefixes: BTreeSet<String> = BTreeSet::new();
    // Also one that is not declared: some services know a few by themselves.
    prefixes.extend(tokens.iter().filter_map(|(token, ..)| match token {
        Token::Name(prefix, _) => Some(prefix.clone()),
        _ => None,
    }));
    let mut declares = BTreeSet::new();
    let code: Vec<usize> = (0..tokens.len()).filter(|i| tokens[*i].0 != Token::Comment).collect();
    for (n, &at) in code.iter().enumerate() {
        let Token::Word(said) = &tokens[at].0 else { continue };
        let next = |k: usize| code.get(n + k).map(|i| (*i, &tokens[*i].0));
        if said.eq_ignore_ascii_case("BASE") {
            declares.extend(next(1).map(|(i, _)| i));
        } else if said.eq_ignore_ascii_case("PREFIX") {
            if let (Some((_, Token::Name(prefix, _))), Some((i, Token::Iri(space)))) = (next(1), next(2)) {
                declares.insert(i);
                // The last one of a name counts.
                spaces.retain(|_, named| named != prefix);
                spaces.insert(space.clone(), prefix.clone());
            }
        }
    }
    let mut added = BTreeMap::new();
    let mut parts: Vec<Shade> = Vec::new();
    let mut push = |text: String, kind: Option<&'static str>| {
        if !text.is_empty() {
            parts.push(Shade { text, kind });
        }
    };
    let begin = code.first().map(|i| tokens[*i].1);
    let mut body: Vec<(String, Option<&'static str>)> = Vec::new();
    let mut done = 0;
    for (i, (token, from, to)) in tokens.iter().enumerate() {
        if begin == Some(*from) {
            // What comes before the query are its comments: the prefixes go below them.
            for (text, kind) in body.drain(..) {
                push(text, kind);
            }
            push(word(done, *from), None);
            done = *from;
        }
        body.push((word(done, *from), None));
        let short = match token {
            Token::Iri(iri) if shorten && whole && !declares.contains(&i) => split(iri).map(|(space, name)| {
                let prefix = spaces.entry(space.to_string()).or_insert_with(|| {
                    let known = KNOWN.iter().find(|(_, at)| *at == space).map(|(prefix, _)| prefix.to_string());
                    let first = known.unwrap_or_else(|| prefix_for(space));
                    let free = |prefix: &String| !prefixes.contains(prefix);
                    let new = std::iter::once(first.clone())
                        .chain((2..).map(|n| format!("{first}{n}")))
                        .find(free)
                        .expect("one of endless names is free");
                    prefixes.insert(new.clone());
                    added.insert(new.clone(), space.to_string());
                    new
                });
                // A name goes on until something ends it, which the brackets of an IRI did. What is before it
                // is taken as it is written by now, as that can be a name in the place of an IRI too.
                let joins = |c: char| is_name(c) || matches!(c, ':' | '%' | '\\');
                let last = body.iter().rev().find_map(|(text, _)| text.chars().last());
                let before = last.is_some_and(|c| joins(c) || matches!(c, '.' | '?' | '$' | '<'));
                // A dot ends it only where nothing goes on after the dot.
                let goes_on = || chars.get(to + 1).is_some_and(|c| !c.is_whitespace());
                let after = chars.get(*to).is_some_and(|c| joins(*c) || (*c == '.' && goes_on()));
                let space = |is_needed: bool| if is_needed { " " } else { "" };
                format!("{}{prefix}:{name}{}", space(before), space(after))
            }),
            _ => None,
        };
        body.push((short.unwrap_or_else(|| word(*from, *to)), kind_of(token)));
        done = *to;
    }
    for (prefix, space) in &added {
        push("PREFIX".to_string(), Some("keyword"));
        push(" ".to_string(), None);
        push(format!("{prefix}:"), Some("name"));
        push(" ".to_string(), None);
        push(format!("<{space}>"), Some("name"));
        push("\n".to_string(), None);
    }
    for (text, kind) in body {
        push(text, kind);
    }
    push(word(done, chars.len()), None);
    Shown { text: parts.iter().map(|part| part.text.as_str()).collect(), parts }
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
    fn an_optional_holds_only_by_what_nothing_else_gives_a_value() {
        assert_eq!(
            lines(
                "VALUES ?r { 1 } BIND(?q AS ?s) ?a c:up+ ?b OPTIONAL { ?a c:r ?r } OPTIONAL { ?a c:s ?s } \
                 OPTIONAL { ?a c:t ?b } OPTIONAL { ?a c:u ?u BIND(1 AS ?hit) } OPTIONAL { ?a c:v ?v } ?a c:w ?v"
            ),
            ["?a r ?r if ", "?a s ?s if ", "?a t ?b if ", "?a u ?u if hit|u", "?a v ?v if ", "?a w ?v"]
        );
    }

    #[test]
    fn what_a_condition_makes_equal() {
        let equal = |body: &str| {
            let query = read(&format!("SELECT * {{ {body} }}")).unwrap();
            let line = |e: Equal| format!("{}={}{}", e.left, e.right, e.when.concat().join("|"));
            query.equal.into_iter().map(line).collect::<Vec<_>>()
        };
        assert_eq!(equal("FILTER(?a = ?b)"), ["a=b"]);
        assert_eq!(equal("FILTER((?a = ?b) && (?c > 1 && ?c = ?d))"), ["a=b", "c=d"]);
        assert_eq!(equal("FILTER sameTerm(?a, ?b) BIND(?c AS ?d)"), ["a=b", "c=d"]);
        assert_eq!(equal("OPTIONAL { ?x <u:p> ?a FILTER(?a = ?b) }"), ["a=ba|x"]);
        for other in ["!(?a = ?b)", "?a = ?b || ?c", "?a != ?b", "?a = ?b + 1", "(?a = ?b) = ?c", "?a = 1"] {
            assert!(equal(&format!("FILTER({other})")).is_empty(), "{other}");
        }
        assert!(equal("FILTER NOT EXISTS { ?a <u:p> ?b FILTER(?a = ?b) } FILTER regex(?a, ?b)").is_empty());
    }

    #[test]
    fn the_columns_it_asks_for() {
        let columns = |head: &str| read(&format!("SELECT {head} {{ ?a <u:p> ?b }}")).unwrap().selected;
        let names = |head: &str| columns(head).unwrap().into_iter().collect::<Vec<_>>();
        assert_eq!(names("DISTINCT ?a ((COUNT(?b) * 2) AS ?n) WHERE"), ["a", "n"]);
        assert_eq!(columns("*"), None);
        let equal = read("SELECT (?a AS ?id) (COUNT(?b) AS ?n) { ?a <u:p> ?b }").unwrap().equal;
        assert_eq!(equal, [Equal { left: "a".to_string(), right: "id".to_string(), when: Vec::new() }]);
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
        assert_eq!(refused("BASE <http://x.example/> SELECT * { ?a a <Account> }"), "BASE");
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

    #[test]
    fn a_shown_query_asks_for_the_same() {
        for text in [
            "SELECT ?a WHERE { ?a a <https://x.org/bank#Bank> . OPTIONAL { ?a <https://x.org/bank#name> ?n . } } LIMIT 3",
            "# What it does\n# at length\nPREFIX bank: <https://y.org/> SELECT * { ?a <https://x.org/bank#p>/<https://y.org/q> ?b.?b a<https://y.org/C>.}",
            "PREFIX b: <https://x.org/bank#>\nSELECT * { ?a b:p <https://x.org/bank#c>, <https://x.org/bank#d-e>;<https://x.org/bank#f>\"3\"^^<http://www.w3.org/2001/XMLSchema#int>}",
            "SELECT * { ?a <https://x.org/v1/p> <https://x.org/a%20b>, <https://x.org/>, <urn:x:y>, <https://x.org/p.q> }",
            "SELECT * { ?a <https://x.org/a#p> <https://y.org/a#p> . <https://x.org/b/1>a<https://z.org/a/C>.<https://x.org/b/2> a ?c }",
        ] {
            let shown = for_reader(text, true);
            assert_eq!(read(&shown.text).unwrap().triples, read(text).unwrap().triples, "{}", shown.text);
            assert_eq!(for_reader(&shown.text, true).text, shown.text, "shown again, it stays as it is");
            assert_eq!(for_reader(text, false).text, text);
        }
        // Whatever is next to an IRI, also without a space.
        let next = [
            "<https://x.org/a#p>",
            "<https://x.org/b/1>",
            "<urn:x>",
            "?",
            "$",
            ".",
            "a",
            "1",
            "-",
            ":",
            "%",
            "\\",
            "?v",
            "<",
            ">",
            "b:c",
            "\"s\"",
            "@en",
            "^^",
            " ",
            "#c\n",
            "(",
            "/",
            "_:b",
            "}",
        ];
        let meant = |text: &str| {
            let mut parts = Vec::new();
            scan(text, &mut parts).ok()?;
            let mut parts: Vec<Token> =
                parts.into_iter().map(|(token, ..)| token).filter(|token| *token != Token::Comment).collect();
            let mut spaces = BTreeMap::new();
            while let [Token::Word(word), Token::Name(prefix, _), Token::Iri(space), ..] = &parts[..] {
                if word != "PREFIX" {
                    break;
                }
                spaces.insert(prefix.clone(), space.clone());
                parts.drain(..3);
            }
            let whole = |token| match token {
                Token::Name(prefix, name) if spaces.contains_key(&prefix) => {
                    Token::Iri(spaces[&prefix].clone() + &name)
                }
                other => other,
            };
            Some(parts.into_iter().map(whole).collect::<Vec<_>>())
        };
        let mut tried = 0;
        for before in next {
            for (after, last) in next.iter().flat_map(|after| next.map(|last| (after, last))) {
                let text = format!("{before}<https://x.org/a#o>{after}{last}");
                let Some(same) = meant(&text) else { continue };
                tried += 1;
                let shown = for_reader(&text, true).text;
                assert_eq!(meant(&shown), Some(same), "{text} is shown as {shown}");
            }
        }
        assert!(tried > 5000, "{tried}");
        let based = "BASE <https://x.org/a/b> SELECT * { <c/d> a <https://x.org/a/C> }";
        assert_eq!(
            for_reader(based, true).text,
            "PREFIX x: <https://x.org/a/>\nBASE <https://x.org/a/b> SELECT * { <c/d> a x:C }"
        );
        for broken in ["SELECT ?a { ?a <https://x.org/p> \"no end", "", "# only this", "{ \u{e9} ' }"] {
            let shown = for_reader(broken, true);
            assert_eq!(shown.text, broken);
            assert_eq!(shown.parts.iter().map(|part| part.text.as_str()).collect::<String>(), broken);
        }
    }
}

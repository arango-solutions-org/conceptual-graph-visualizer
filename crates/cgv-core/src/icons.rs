//! The icon names that a style can use, and which one a class gets when no style names one
//! (`CGV-FR-11`).
//!
//! The choice goes by the class's own name: its label, then its local name. It never looks at
//! property names, values or collections (`CGV-CC-8`), and it changes how a class looks, not
//! what a node is. A class whose name says nothing here gets no icon.
//!
//! The drawings are in `packages/react/src/icons.ts`, one for each name.

use std::collections::BTreeMap;
use std::sync::OnceLock;

use crate::project::local_name;

/// Written in a style for "no icon": it stops an automatic one, and one from a superclass.
pub const NONE: &str = "none";

/// Each icon, and the names of things it stands for: singular, in lower case, several words at
/// most. A word that says too little even on its own is not here: a "plant" is a factory or a leaf.
const ICONS: &[(&str, &[&str])] = &[
    (
        "account",
        &["account", "user account", "customer account", "login", "profile", "user profile", "customer profile"],
    ),
    ("alert", &["alert", "notification", "alarm", "reminder"]),
    ("animal", &["animal", "pet", "dog", "cat"]),
    (
        "app",
        &[
            "app",
            "application",
            "software",
            "web application",
            "software application",
            "mobile application",
            "computer program",
        ],
    ),
    ("award", &["award", "certificate", "certification", "qualification", "achievement", "medal"]),
    (
        "bank",
        &[
            "bank",
            "government",
            "ministry",
            "museum",
            "treasury",
            "institution",
            "authority",
            "regulator",
            "central bank",
            "commercial bank",
            "investment bank",
            "retail bank",
            "savings bank",
        ],
    ),
    ("book", &["book", "manual", "guide", "handbook", "library"]),
    ("bot", &["bot", "robot", "chatbot", "ai agent", "virtual assistant", "ai assistant"]),
    ("briefcase", &["job", "occupation", "profession", "project", "portfolio", "case", "engagement"]),
    ("bug", &["bug"]),
    (
        "building",
        &[
            "building",
            "company",
            "organization",
            "organisation",
            "corporation",
            "firm",
            "enterprise",
            "business",
            "employer",
            "subsidiary",
            "branch",
            "headquarters",
            "office",
            "agency",
            "legal entity",
            "business partner",
            "bank branch",
        ],
    ),
    (
        "calendar",
        &["event", "meeting", "appointment", "calendar", "schedule", "period", "reservation", "booking", "date"],
    ),
    ("camera", &["camera"]),
    ("campaign", &["campaign", "promotion", "advertisement", "announcement"]),
    ("car", &["car", "vehicle", "automobile"]),
    (
        "chart",
        &["chart", "metric", "measure", "measurement", "statistic", "indicator", "kpi", "usage", "forecast", "trend"],
    ),
    ("chat", &["message", "comment", "conversation", "chat", "post", "reply", "feedback", "blog post"]),
    ("chip", &["chip", "processor", "cpu", "gpu"]),
    ("clock", &["time", "duration", "shift", "timestamp", "work shift"]),
    ("cloud", &["cloud", "cloud service"]),
    ("code", &["code", "script", "function", "api", "source file", "endpoint", "source code"]),
    ("coins", &["coin", "budget", "cost", "fee", "tax", "price"]),
    ("computer", &["computer", "device", "laptop", "workstation"]),
    ("contact", &["contact", "contact person", "address book"]),
    ("contract", &["contract", "agreement", "lease", "treaty", "deed"]),
    ("credit-card", &["credit card", "debit card", "payment card", "bank card"]),
    (
        "database",
        &["database", "dataset", "data set", "data source", "data store", "repository", "table", "database table"],
    ),
    ("dna", &["gene", "genome", "dna", "protein", "chromosome"]),
    ("doctor", &["doctor", "physician", "nurse", "diagnosis", "treatment"]),
    (
        "document",
        &[
            "document",
            "file",
            "report",
            "article",
            "paper",
            "publication",
            "statement",
            "specification",
            "form",
            "record",
            "order form",
            "application form",
        ],
    ),
    ("droplet", &["water", "oil", "liquid"]),
    (
        "education",
        &[
            "school",
            "university",
            "college",
            "course",
            "education",
            "degree",
            "lesson",
            "training course",
            "academic degree",
        ],
    ),
    (
        "employee",
        &["employee", "worker", "staff member", "badge", "identity card", "passport", "identity", "factory worker"],
    ),
    ("energy", &["energy", "electricity", "power", "power station", "electric power"]),
    ("factory", &["factory", "manufacturer", "producer", "supplier", "power plant", "manufacturing plant"]),
    ("flag", &["flag", "milestone"]),
    (
        "flask",
        &["experiment", "laboratory", "lab", "chemical", "compound", "sample", "chemical compound", "blood sample"],
    ),
    ("folder", &["folder", "directory", "collection"]),
    ("food", &["food", "restaurant", "meal", "recipe", "dish"]),
    ("gauge", &["gauge", "score", "speed"]),
    ("globe", &["country", "world", "nation", "website", "web site", "web page", "webpage"]),
    (
        "goal",
        &["goal", "objective", "target", "opportunity", "prospect", "sales opportunity", "sales lead", "sales target"],
    ),
    (
        "group",
        &[
            "group",
            "team",
            "household",
            "family",
            "community",
            "department",
            "crew",
            "committee",
            "user group",
            "customer group",
            "working group",
        ],
    ),
    ("health", &["disease", "disorder", "symptom", "illness"]),
    ("home", &["home", "house", "residence", "dwelling", "apartment"]),
    ("hospital", &["hospital", "clinic"]),
    ("hotel", &["hotel"]),
    ("idea", &["idea", "concept", "insight", "topic", "hypothesis", "theory"]),
    ("image", &["image", "photo", "photograph", "picture"]),
    ("key", &["key", "secret", "password", "token"]),
    ("leaf", &["species", "tree", "crop", "leaf"]),
    ("link", &["link", "connection", "relationship"]),
    (
        "location",
        &[
            "location",
            "place",
            "address",
            "site",
            "venue",
            "city",
            "town",
            "village",
            "point of interest",
            "postal address",
            "street address",
            "mailing address",
            "billing address",
            "shipping address",
            "delivery address",
            "home address",
            "construction site",
            "production site",
        ],
    ),
    ("lock", &["lock", "permission", "privilege", "access right"]),
    ("mail", &["mail", "email", "e mail", "letter", "mailbox", "email message", "email address"]),
    ("map", &["map", "region", "territory", "zone", "district", "area"]),
    ("medicine", &["medicine", "medication", "drug", "pill", "prescription"]),
    ("money", &["money", "payment", "cash", "currency", "loan", "salary", "dividend", "revenue"]),
    ("music", &["music", "song", "track", "album"]),
    ("network", &["network", "subnet", "network interface", "ip address", "mac address"]),
    ("news", &["news", "newspaper", "press release", "journal", "news article"]),
    ("package", &["product", "package", "parcel", "goods", "sku", "item", "line item", "order item", "inventory item"]),
    ("part", &["part", "component", "module", "plugin", "extension", "assembly"]),
    ("phone", &["phone", "telephone", "phone number", "phone call", "call"]),
    ("plane", &["plane", "airplane", "aircraft", "flight", "airport", "airline"]),
    ("receipt", &["receipt", "invoice", "bill", "expense", "utility bill"]),
    ("route", &["route", "path", "journey", "trip", "itinerary"]),
    ("router", &["router", "network switch", "access point"]),
    (
        "rule",
        &[
            "law",
            "regulation",
            "court",
            "judgment",
            "judgement",
            "statute",
            "legislation",
            "lawsuit",
            "legal case",
            "district court",
            "supreme court",
        ],
    ),
    ("search", &["search", "query", "query event", "search query"]),
    ("sensor", &["sensor", "signal", "antenna", "beacon"]),
    ("server", &["server", "host", "virtual machine"]),
    ("service", &["service", "process", "machine", "engine", "equipment", "procedure", "configuration", "setting"]),
    (
        "shield",
        &[
            "policy",
            "control",
            "insurance",
            "protection",
            "insurance policy",
            "security policy",
            "information security",
            "cyber security",
            "cybersecurity",
            "access control",
            "internal control",
            "security control",
        ],
    ),
    ("ship", &["ship", "vessel", "boat"]),
    ("shopping-cart", &["order", "purchase", "cart", "purchase order", "sales order", "basket", "customer order"]),
    ("smartphone", &["smartphone", "mobile", "mobile phone", "mobile device", "cell phone"]),
    ("star", &["rating", "review", "star", "customer review", "product review"]),
    (
        "store",
        &[
            "store",
            "shop",
            "merchant",
            "retailer",
            "vendor",
            "seller",
            "market",
            "marketplace",
            "retail store",
            "online store",
            "grocery store",
            "department store",
        ],
    ),
    ("survey", &["survey", "questionnaire", "checklist", "assessment", "inspection", "audit"]),
    ("tag", &["tag", "label", "category", "keyword", "brand"]),
    ("task", &["task", "todo", "action item", "work item", "work order"]),
    ("text", &["text", "chunk", "paragraph", "passage", "sentence", "section", "snippet", "excerpt"]),
    ("ticket", &["ticket", "support ticket", "support case"]),
    ("tool", &["tool", "maintenance", "repair"]),
    ("train", &["train", "railway"]),
    ("transfer", &["transfer", "transaction", "exchange", "trade", "bank transfer"]),
    ("truck", &["truck", "shipment", "delivery"]),
    (
        "user",
        &[
            "user",
            "person",
            "people",
            "individual",
            "human",
            "man",
            "woman",
            "member",
            "owner",
            "holder",
            "author",
            "customer",
            "client",
            "consumer",
            "buyer",
            "subscriber",
            "guest",
            "patient",
            "student",
            "resident",
            "citizen",
            "passenger",
            "party",
            "account holder",
            "policy holder",
            "card holder",
        ],
    ),
    ("video", &["video", "film", "movie", "episode"]),
    (
        "wallet",
        &[
            "wallet",
            "bank account",
            "savings account",
            "checking account",
            "current account",
            "deposit account",
            "savings",
            "checking",
        ],
    ),
    ("warehouse", &["warehouse", "depot", "distribution center"]),
    (
        "warning",
        &[
            "warning",
            "incident",
            "issue",
            "risk",
            "problem",
            "error",
            "defect",
            "fault",
            "failure",
            "hazard",
            "threat",
            "vulnerability",
        ],
    ),
    ("weather", &["weather", "climate", "weather event"]),
];

/// Words that mean the above on their own, and often something else after another word: an "order"
/// is a purchase, a "court order" is not, nor is a "decision tree" a plant.
const ALONE: &[&str] = &[
    "address",
    "album",
    "application",
    "area",
    "assembly",
    "badge",
    "bank",
    "bill",
    "book",
    "branch",
    "call",
    "case",
    "checking",
    "client",
    "climate",
    "cloud",
    "code",
    "collection",
    "compound",
    "control",
    "course",
    "court",
    "degree",
    "device",
    "dish",
    "engagement",
    "episode",
    "exchange",
    "extension",
    "factory",
    "family",
    "film",
    "form",
    "function",
    "group",
    "guide",
    "holder",
    "host",
    "house",
    "identity",
    "image",
    "issue",
    "item",
    "job",
    "journal",
    "key",
    "label",
    "leaf",
    "library",
    "map",
    "market",
    "measure",
    "order",
    "parcel",
    "part",
    "party",
    "passage",
    "path",
    "plane",
    "post",
    "power",
    "processor",
    "producer",
    "profile",
    "promotion",
    "review",
    "sample",
    "savings",
    "section",
    "sentence",
    "shift",
    "signal",
    "site",
    "star",
    "store",
    "table",
    "target",
    "track",
    "treatment",
    "tree",
    "vessel",
    "warehouse",
    "worker",
    "zone",
];

/// The most words that an entry above has.
const LONGEST: usize = 3;

/// Every icon name, in order. `none` is not one of them.
pub fn names() -> impl Iterator<Item = &'static str> {
    ICONS.iter().map(|(name, _)| *name)
}

pub fn is_known(name: &str) -> bool {
    name == NONE || ICONS.binary_search_by(|(known, _)| known.cmp(&name)).is_ok()
}

fn by_word() -> &'static BTreeMap<&'static str, &'static str> {
    static TABLE: OnceLock<BTreeMap<&'static str, &'static str>> = OnceLock::new();
    TABLE.get_or_init(|| ICONS.iter().flat_map(|(icon, words)| words.iter().map(|word| (*word, *icon))).collect())
}

/// The icon for a class of this name, if the name says what it is. A label that gives no icon
/// leaves it to the local name, but not to a word that the label has too: a "Court Order" is no
/// order, even if its local name is "Order".
pub fn for_class(label: &str, iri: &str) -> Option<&'static str> {
    if let Some((_, icon)) = for_name(label) {
        return Some(icon);
    }
    let (phrase, icon) = for_name(local_name(iri))?;
    let refused = words(label);
    let is_refused = |word: &str| refused.iter().any(|w| w == word || singular_phrase(std::slice::from_ref(w)) == word);
    (!phrase.split(' ').all(is_refused)).then_some(icon)
}

/// The icon that someone may have meant by a name that the set lacks: "mdi:person" is a user.
pub fn meant_by(name: &str) -> Option<&'static str> {
    for_name(name.rsplit(':').next().unwrap_or(name)).map(|(_, icon)| icon)
}

/// The words of a name that decide, and their icon. An English name ends in what the thing is: a
/// "support ticket" is a ticket, and a "ticket status" is not. So the last words decide, as many of
/// them as are known together. With a joining word the whole must be known: a "bill of materials"
/// is no bill.
fn for_name(name: &str) -> Option<(String, &'static str)> {
    let words = words(name);
    let whole = singular_phrase(&words);
    if let Some(icon) = by_word().get(whole.as_str()) {
        return Some((whole, icon));
    }
    if words.iter().any(|word| JOINING.contains(&word.as_str())) {
        return None;
    }
    (1..=LONGEST.min(words.len())).rev().find_map(|n| {
        let ending = singular_phrase(&words[words.len() - n..]);
        let icon = by_word().get(ending.as_str()).filter(|_| ALONE.binary_search(&ending.as_str()).is_err())?;
        Some((ending, *icon))
    })
}

/// Words that join two things, after which the last one is not what the name stands for.
const JOINING: [&str; 21] = [
    "about", "against", "and", "as", "at", "between", "by", "for", "from", "in", "of", "on", "or", "over", "per", "to",
    "under", "versus", "via", "with", "without",
];

/// The words of "CustomerAccount", "customer_account" and "NPSSurvey2", in lower case and
/// without numbers. What stands in brackets is a remark and left out: "Account (legacy)".
fn words(name: &str) -> Vec<String> {
    let mut words: Vec<String> = Vec::new();
    let mut word = String::new();
    let letters: Vec<char> = name.chars().take_while(|c| *c != '(').collect();
    for (i, &c) in letters.iter().enumerate() {
        let before = i.checked_sub(1).map(|j| letters[j]);
        let starts = c.is_uppercase()
            && (before.is_some_and(char::is_lowercase)
                || (before.is_some_and(char::is_uppercase)
                    && letters.get(i + 1).is_some_and(|n| n.is_lowercase())
                    && !is_plural_of_capitals(&letters[i + 1..])));
        if (starts || !c.is_alphabetic()) && !word.is_empty() {
            words.push(std::mem::take(&mut word));
        }
        if c.is_alphabetic() {
            word.extend(c.to_lowercase());
        }
    }
    if !word.is_empty() {
        words.push(word);
    }
    words
}

/// Whether what follows a capital is the "s" of "KPIs", and not the start of a word.
fn is_plural_of_capitals(after: &[char]) -> bool {
    after.first() == Some(&'s') && !after.get(1).is_some_and(|c| c.is_lowercase())
}

/// The words as one phrase, the last one in the singular, if that is a word of the table.
fn singular_phrase(words: &[String]) -> String {
    let phrase = words.join(" ");
    let known = |candidate: String| by_word().contains_key(candidate.as_str()).then_some(candidate);
    if by_word().contains_key(phrase.as_str()) {
        return phrase;
    }
    let ending =
        |suffix: &str, instead: &str| phrase.strip_suffix(suffix).and_then(|stem| known(format!("{stem}{instead}")));
    ending("ies", "y").or_else(|| ending("es", "")).or_else(|| ending("s", "")).unwrap_or(phrase.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_table_is_in_order_and_no_word_has_two_icons() {
        let names: Vec<&str> = names().collect();
        assert!(names.windows(2).all(|pair| pair[0] < pair[1]), "is_known searches by halves");
        let all: Vec<&str> = ICONS.iter().flat_map(|(_, words)| words.iter().copied()).collect();
        assert_eq!(all.len(), by_word().len(), "a word is listed twice");
        for word in all {
            assert_eq!(words(word).join(" "), word, "written as `words` gives it");
            assert!(word.split(' ').count() <= LONGEST, "{word} has too many words");
        }
        assert!(!names.contains(&NONE));
        assert!(ALONE.windows(2).all(|pair| pair[0] < pair[1]), "for_name searches by halves");
        assert!(ALONE.iter().all(|word| by_word().contains_key(word)));
    }

    #[test]
    fn the_last_words_of_a_name_decide() {
        for (name, icon) in [
            ("Customer Account", Some("account")),
            ("SavingsAccount", Some("wallet")),
            ("support_tickets", Some("ticket")),
            ("NPSSurvey2", Some("survey")),
            ("Companies", Some("building")),
            ("KPIs", Some("chart")),
            ("SKUs", Some("package")),
            ("APIsInUse", None),
            ("RiskProfile", None),
            ("Customer profile", Some("account")),
            ("Data Warehouse", None),
            ("Docker Image", None),
            ("KeyValueStore", None),
            ("BindingSite", None),
            ("DrugTarget", None),
            ("BloodBank", None),
            ("Central Bank", Some("bank")),
            ("Boxes", None),
            ("Head of Department", None),
            ("Point of interest", Some("location")),
            ("Member of parliament", None),
            ("BillOfMaterials", None),
            ("PowerOfAttorney", None),
            ("RevenuePerCustomer", None),
            ("Report on Risk", None),
            ("Customer and Account", None),
            ("Bills", Some("receipt")),
            ("Order", Some("shopping-cart")),
            ("SalesOrders", Some("shopping-cart")),
            ("CourtOrder", None),
            ("TeamLead", None),
            ("DecisionTree", None),
            ("PostalCode", None),
            ("PoliticalParty", None),
            ("ResearchAssistant", None),
            ("LoanApplication", None),
            ("Account (legacy)", Some("account")),
            ("Ticket status", None),
            ("Entity", None),
            ("", None),
            ("Q42", None),
            ("Straße", None),
        ] {
            assert_eq!(for_name(name).map(|(_, icon)| icon), icon, "{name}");
        }
    }

    #[test]
    fn the_label_comes_before_the_local_name() {
        assert_eq!(for_class("Bank", "https://example.org/onto#Person"), Some("bank"));
        assert_eq!(for_class("Kunde", "https://example.org/onto#Customer"), Some("user"));
        assert_eq!(for_class("Kunde", "urn:example:C1042"), None);
        assert_eq!(for_class("Court Order", "urn:example:Order"), None);
        assert_eq!(for_class("Court Orders", "urn:example:Order"), None);
        assert_eq!(for_class("Bill of Materials", "urn:example:Bill"), None);
        assert_eq!(for_class("Ticket status", "urn:example:Ticket"), None);
        assert_eq!(for_class("Kunde in Deutschland", "https://example.org/onto#Customer"), Some("user"));
        assert_eq!(for_class("Kunde (Customer)", "https://example.org/onto#Customer"), Some("user"));
        assert_eq!(for_class("Compte client", "https://example.org/onto#CustomerAccount"), Some("account"));
        assert_eq!(for_class("", "https://example.org/onto/Customer/"), Some("user"));
    }
}

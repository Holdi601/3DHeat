//! Fog of war on the shared documents: a mission opened under fog is sent to
//! each member as the side they play sees it, so nothing hidden from a side
//! ever reaches a member of it. The rules (mirrored by the viewer's
//! `src/tactics/fog.ts`):
//!
//! - an entity may carry `vis`: the sides that may see it (`[]`: mission
//!   makers only; absent: everyone);
//! - a document's meta may hold `fog: {on, reveal?, owner?, locked?}`; with
//!   `on` and without `reveal` it is redacted for every member not in the
//!   mission maker view;
//! - redacted, an entity whose `vis` does not name the member's side is left
//!   out, and inside any value (the meta's, an entity's fields) an array's
//!   element that is an object with such a `vis` is left out too. Nothing
//!   else changes.

use std::collections::HashMap;

use serde_json::{json, Map, Value};

use crate::doc::{Checked, Doc};
use crate::proto::{Op, OpKind};

/// The document's fog settings, when it has them.
pub fn fog_of(doc: &Doc) -> Option<&Map<String, Value>> {
    doc.meta.get("fog")?.as_object()
}

/// Whether the document is under fog now (on, not revealed for the debrief).
pub fn fog_on(doc: &Doc) -> bool {
    fog_of(doc).is_some_and(|f| {
        f.get("on") == Some(&Value::Bool(true)) && f.get("reveal") != Some(&Value::Bool(true))
    })
}

/// Who opened the mission under fog (their client key).
pub fn fog_owner(doc: &Doc) -> Option<&str> {
    fog_of(doc)?.get("owner")?.as_str()
}

/// Whether members may no longer change the side they picked.
pub fn fog_locked(doc: &Doc) -> bool {
    fog_on(doc) && fog_of(doc).is_some_and(|f| f.get("locked") == Some(&Value::Bool(true)))
}

/// Whether a value (an entity's fields, an element of an array) may be seen by `side`.
pub fn visible_fields(f: &Map<String, Value>, side: &str) -> bool {
    match f.get("vis") {
        Some(Value::Array(sides)) => {
            !side.is_empty() && sides.iter().any(|s| s.as_str() == Some(side))
        }
        _ => true,
    }
}

pub fn visible(v: &Value, side: &str) -> bool {
    match v {
        Value::Object(f) => visible_fields(f, side),
        _ => true,
    }
}

/// A value as `side` sees it: hidden elements left out of every array in it.
pub fn redact(v: &Value, side: &str) -> Value {
    match v {
        Value::Array(xs) => Value::Array(
            xs.iter()
                .filter(|x| visible(x, side))
                .map(|x| redact(x, side))
                .collect(),
        ),
        Value::Object(m) => Value::Object(redact_map(m, side)),
        _ => v.clone(),
    }
}

pub fn redact_map(m: &Map<String, Value>, side: &str) -> Map<String, Value> {
    m.iter()
        .map(|(k, v)| (k.clone(), redact(v, side)))
        .collect()
}

/// The document's JSON (as `Doc::to_json`) as `side` sees it.
pub fn doc_json_for(doc: &Doc, side: &str) -> String {
    let colls: Map<String, Value> = doc
        .colls
        .iter()
        .map(|(k, xs)| {
            (
                k.clone(),
                Value::Array(
                    xs.iter()
                        .filter(|e| visible_fields(&e.fields, side))
                        .map(|e| Value::Object(redact_map(&e.fields, side)))
                        .collect(),
                ),
            )
        })
        .collect();
    json!({ "meta": redact_map(&doc.meta, side), "colls": colls }).to_string()
}

/// Whether a batch can change who sees what: `vis` set or unset, an entity
/// replaced (its `vis` may differ), the fog settings changed. Members under
/// fog then get the whole state again instead of the batch.
pub fn changes_visibility(ops: &[Checked], before: &Doc) -> bool {
    ops.iter().any(|o| match o {
        Checked::Meta { fields, unset } => {
            fields.contains_key("fog") || unset.iter().any(|k| k == "fog")
        }
        Checked::Set { fields, unset, .. } => {
            fields.contains_key("vis") || unset.iter().any(|k| k == "vis")
        }
        Checked::Add { coll, id, .. } => before.entity(coll, id).is_some(),
        Checked::Del { .. } => false,
    })
}

/// Whether each operation's entity is seen by each side, as the document stood before the batch
/// (the batch changes no visibility, see `changes_visibility`): what `redact_ops` needs.
pub struct Targets {
    before: HashMap<(String, String), Map<String, Value>>,
}

impl Targets {
    pub fn of(ops: &[Checked], before: &Doc) -> Self {
        let mut m = HashMap::new();
        for o in ops {
            if let Checked::Set { coll, id, .. } | Checked::Del { coll, id } = o {
                if let Some(e) = before.entity(coll, id) {
                    m.insert((coll.clone(), id.clone()), e.fields.clone());
                }
            }
        }
        Targets { before: m }
    }
}

fn parse(json: &str) -> Map<String, Value> {
    serde_json::from_str::<Map<String, Value>>(if json.is_empty() { "{}" } else { json })
        .unwrap_or_default()
}

/// A batch's operations as `side` sees them: on hidden entities left out, values redacted. An
/// operation on an entity that is not there (it does nothing) is left out too.
pub fn redact_ops(ops: &[Op], targets: &Targets, side: &str) -> Vec<Op> {
    let mut added: HashMap<(String, String), bool> = HashMap::new();
    let mut out = Vec::with_capacity(ops.len());
    for o in ops {
        let key = (o.coll.clone(), o.id.clone());
        match OpKind::try_from(o.kind) {
            Ok(OpKind::Meta) => {
                let fields = redact_map(&parse(&o.json), side);
                out.push(Op {
                    json: Value::Object(fields).to_string(),
                    ..o.clone()
                });
            }
            Ok(OpKind::Add) => {
                let value = parse(&o.json);
                let seen = visible_fields(&value, side);
                added.insert(key, seen);
                if seen {
                    out.push(Op {
                        json: Value::Object(redact_map(&value, side)).to_string(),
                        ..o.clone()
                    });
                }
            }
            Ok(OpKind::Set) | Ok(OpKind::Del) => {
                let seen = added
                    .get(&key)
                    .copied()
                    .or_else(|| targets.before.get(&key).map(|f| visible_fields(f, side)))
                    .unwrap_or(false);
                if !seen {
                    continue;
                }
                if o.kind == OpKind::Set as i32 {
                    out.push(Op {
                        json: Value::Object(redact_map(&parse(&o.json), side)).to_string(),
                        ..o.clone()
                    });
                } else {
                    added.insert(key, false);
                    out.push(o.clone());
                }
            }
            _ => {}
        }
    }
    out
}

/// Whether a member under fog, playing `side`, may make this change: never to what they cannot
/// see, never over a meta field that holds something hidden from them (they would overwrite it).
pub fn may_restricted(op: &Checked, doc: Option<&Doc>, side: &str) -> bool {
    let Some(doc) = doc else {
        return true;
    };
    match op {
        Checked::Add { coll, id, .. }
        | Checked::Set { coll, id, .. }
        | Checked::Del { coll, id } => doc
            .entity(coll, id)
            .is_none_or(|e| visible_fields(&e.fields, side)),
        Checked::Meta { fields, unset } => fields
            .keys()
            .chain(unset.iter())
            .all(|k| doc.meta.get(k).is_none_or(|v| redact(v, side) == *v)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::doc::check_op;

    fn op(kind: OpKind, coll: &str, id: &str, json: &str) -> Op {
        Op {
            kind: kind as i32,
            coll: coll.into(),
            id: id.into(),
            json: json.into(),
            unset: vec![],
            index: None,
        }
    }

    fn doc(ops: &[Op]) -> Doc {
        let mut d = Doc::default();
        let checked: Vec<_> = ops.iter().map(|o| check_op(o).unwrap()).collect();
        let mut room = 1000;
        d.apply(&checked, None, &mut room).unwrap();
        d
    }

    fn mission() -> Doc {
        doc(&[
            op(
                OpKind::Meta,
                "",
                "",
                r#"{"fog":{"on":true},"mission":{"groups":[{"name":"Blue 1","vis":["blue"]},{"name":"Red SAM","vis":["red"]},{"name":"Open"}]}}"#,
            ),
            op(
                OpKind::Add,
                "figures",
                "fb",
                r#"{"label":"Viper","vis":["blue"]}"#,
            ),
            op(
                OpKind::Add,
                "figures",
                "fr",
                r#"{"label":"SA-6","vis":["red"]}"#,
            ),
            op(
                OpKind::Add,
                "figures",
                "fm",
                r#"{"label":"Trigger","vis":[]}"#,
            ),
            op(OpKind::Add, "figures", "fa", r#"{"label":"Airfield"}"#),
            op(
                OpKind::Add,
                "tasks",
                "t1",
                r#"{"figures":["fb"],"steps":[{"x":1,"vis":["red"]},{"x":2}]}"#,
            ),
        ])
    }

    #[test]
    fn redaction_drops_hidden_entities_and_elements() {
        let d = mission();
        let blue = doc_json_for(&d, "blue");
        assert!(
            blue.contains("Viper")
                && blue.contains("Airfield")
                && blue.contains("Blue 1")
                && blue.contains("Open")
        );
        assert!(
            !blue.contains("SA-6")
                && !blue.contains("\"fr\"")
                && !blue.contains("Red SAM")
                && !blue.contains("Trigger")
        );
        // Nested inside an entity's fields too.
        assert!(!blue.contains("\"x\":1"));
        assert!(blue.contains("\"x\":2"));
        let red = doc_json_for(&d, "red");
        assert!(red.contains("SA-6") && !red.contains("Viper") && !red.contains("Blue 1"));
        // No side: only what carries no `vis`; makers' things for nobody.
        let none = doc_json_for(&d, "");
        assert!(
            none.contains("Airfield")
                && !none.contains("Viper")
                && !none.contains("SA-6")
                && !none.contains("Trigger")
        );
    }

    #[test]
    fn fog_settings() {
        let mut d = mission();
        assert!(fog_on(&d));
        assert!(!fog_locked(&d));
        d.meta.insert(
            "fog".into(),
            json!({"on": true, "reveal": true, "owner": "k", "locked": true}),
        );
        assert!(!fog_on(&d));
        assert!(!fog_locked(&d));
        assert_eq!(fog_owner(&d), Some("k"));
        d.meta
            .insert("fog".into(), json!({"on": true, "locked": true}));
        assert!(fog_locked(&d));
    }

    #[test]
    fn batches_redacted_per_side() {
        let d = mission();
        let ops = [
            op(OpKind::Set, "figures", "fr", r#"{"label":"SA-6 moved"}"#),
            op(OpKind::Set, "figures", "fb", r#"{"label":"Viper 1"}"#),
            op(OpKind::Del, "figures", "fm", ""),
            op(
                OpKind::Add,
                "figures",
                "fr2",
                r#"{"label":"SA-11","vis":["red"]}"#,
            ),
            op(OpKind::Set, "figures", "fr2", r#"{"x":3}"#),
            op(
                OpKind::Add,
                "notes",
                "n",
                r#"{"text":"all","list":[{"a":1,"vis":["red"]}]}"#,
            ),
            op(OpKind::Set, "figures", "gone", r#"{"x":3}"#),
            op(
                OpKind::Meta,
                "",
                "",
                r#"{"title":"T","mission":{"groups":[{"name":"Red SAM","vis":["red"]}]}}"#,
            ),
        ];
        let checked: Vec<_> = ops.iter().map(|o| check_op(o).unwrap()).collect();
        assert!(!changes_visibility(&checked, &d));
        let t = Targets::of(&checked, &d);
        let blue = redact_ops(&ops, &t, "blue");
        let text = format!("{blue:?}");
        assert!(!text.contains("SA-"), "{text}");
        assert!(
            !text.contains("fr2")
                && !text.contains("\"fr\"")
                && !text.contains("fm")
                && !text.contains("Red SAM")
        );
        assert!(text.contains("Viper 1") && blue.iter().any(|o| o.json.contains(r#""title":"T""#)));
        assert_eq!(blue.len(), 3);
        let red = redact_ops(&ops, &t, "red");
        assert_eq!(red.len(), 5, "{red:?}");
    }

    #[test]
    fn visibility_changes_are_found() {
        let d = mission();
        let c = |o: Op| vec![check_op(&o).unwrap()];
        assert!(changes_visibility(
            &c(op(OpKind::Set, "figures", "fb", r#"{"vis":["red"]}"#)),
            &d
        ));
        let mut u = op(OpKind::Set, "figures", "fb", "{}");
        u.unset = vec!["vis".into()];
        assert!(changes_visibility(&c(u), &d));
        assert!(changes_visibility(
            &c(op(OpKind::Add, "figures", "fb", r#"{"label":"x"}"#)),
            &d
        ));
        assert!(!changes_visibility(
            &c(op(OpKind::Add, "figures", "new", r#"{"vis":["red"]}"#)),
            &d
        ));
        assert!(changes_visibility(
            &c(op(OpKind::Meta, "", "", r#"{"fog":{"on":false}}"#)),
            &d
        ));
    }

    #[test]
    fn restricted_members_cannot_touch_what_they_cannot_see() {
        let d = mission();
        let c = |o: Op| check_op(&o).unwrap();
        assert!(!may_restricted(
            &c(op(OpKind::Set, "figures", "fr", r#"{"x":1}"#)),
            Some(&d),
            "blue"
        ));
        assert!(!may_restricted(
            &c(op(OpKind::Del, "figures", "fr", "")),
            Some(&d),
            "blue"
        ));
        assert!(!may_restricted(
            &c(op(OpKind::Add, "figures", "fr", "{}")),
            Some(&d),
            "blue"
        ));
        assert!(may_restricted(
            &c(op(OpKind::Set, "figures", "fb", r#"{"x":1}"#)),
            Some(&d),
            "blue"
        ));
        assert!(may_restricted(
            &c(op(OpKind::Add, "figures", "new", "{}")),
            Some(&d),
            "blue"
        ));
        // The mission field holds a red group: blue may not overwrite it; the title is free.
        assert!(!may_restricted(
            &c(op(OpKind::Meta, "", "", r#"{"mission":{}}"#)),
            Some(&d),
            "blue"
        ));
        assert!(may_restricted(
            &c(op(OpKind::Meta, "", "", r#"{"title":"x"}"#)),
            Some(&d),
            "blue"
        ));
    }
}

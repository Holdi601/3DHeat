//! What a count hands back: arrays by name, as one JSON line of names and places and the bytes behind it.

use serde_json::{json, Value};

#[derive(Default)]
pub struct Bag {
    head: Vec<Value>,
    bytes: Vec<u8>,
}

macro_rules! put {
    ($name:ident, $t:ty, $tag:literal) => {
        pub fn $name(&mut self, name: &str, v: &[$t]) {
            while self.bytes.len() % 8 != 0 {
                self.bytes.push(0);
            }
            self.head.push(json!([name, $tag, self.bytes.len(), v.len()]));
            self.bytes.reserve(std::mem::size_of_val(v));
            for x in v {
                self.bytes.extend_from_slice(&x.to_le_bytes());
            }
        }
    };
}

impl Bag {
    put!(f64s, f64, "f64");
    put!(f32s, f32, "f32");
    put!(i32s, i32, "i32");
    put!(u32s, u32, "u32");
    put!(u16s, u16, "u16");
    put!(i16s, i16, "i16");
    put!(u8s, u8, "u8");
    put!(i8s, i8, "i8");

    pub fn num(&mut self, name: &str, v: f64) {
        self.f64s(name, &[v]);
    }

    /// Another bag's arrays, behind this one's.
    pub fn join(&mut self, o: Bag) {
        while self.bytes.len() % 8 != 0 {
            self.bytes.push(0);
        }
        let from = self.bytes.len() as u64;
        self.head.extend(o.head.into_iter().map(|mut h| {
            h[2] = json!(h[2].as_u64().unwrap_or(0) + from);
            h
        }));
        self.bytes.extend_from_slice(&o.bytes);
    }

    /// The names (`[name, type, first byte, count]` each) and the bytes they point into.
    pub fn done(self) -> (String, Vec<u8>) {
        (Value::Array(self.head).to_string(), self.bytes)
    }
}

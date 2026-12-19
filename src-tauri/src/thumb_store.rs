//! Bounded in-memory image store behind the `avthumb` protocol.
//! Replies carry a short URL instead of a Base64 string that the renderer would
//! have to parse, copy and decode again.

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;
use std::{
    collections::{hash_map::RandomState, BTreeMap, HashMap},
    hash::{BuildHasher, Hasher},
    sync::Arc,
};

pub const STORE_LIMIT: usize = 64 * 1024 * 1024;
const URL_PREFIX: &str = "http://avthumb.localhost/t/";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Thumb {
    pub bytes: Arc<Vec<u8>>,
    pub mime: &'static str,
}

struct Entry {
    thumb: Thumb,
    file_key: String,
    used: u64,
}

pub struct ThumbStore {
    limit: usize,
    total: usize,
    clock: u64,
    entries: HashMap<String, Entry>,
    // Least recently used first.
    order: BTreeMap<u64, String>,
    by_file: HashMap<String, Vec<String>>,
    seed: RandomState,
    issued: u64,
}

impl Default for ThumbStore {
    fn default() -> Self {
        Self::with_limit(STORE_LIMIT)
    }
}

impl ThumbStore {
    pub fn with_limit(limit: usize) -> Self {
        Self {
            limit,
            total: 0,
            clock: 0,
            entries: HashMap::new(),
            order: BTreeMap::new(),
            by_file: HashMap::new(),
            seed: RandomState::new(),
            issued: 0,
        }
    }

    /// Returns a token, or `None` when one image exceeds the whole budget.
    /// The sidecar repeats cached results, so identical images share a token.
    pub fn insert(&mut self, file_key: &str, mime: &'static str, bytes: Vec<u8>) -> Option<String> {
        if bytes.is_empty() || bytes.len() > self.limit {
            return None;
        }
        let existing = self.by_file.get(file_key).and_then(|tokens| {
            tokens
                .iter()
                .find(|token| {
                    self.entries.get(*token).is_some_and(|entry| {
                        entry.thumb.mime == mime && *entry.thumb.bytes == bytes
                    })
                })
                .cloned()
        });
        if let Some(token) = existing {
            self.touch(&token);
            return Some(token);
        }
        while self.total + bytes.len() > self.limit {
            let Some((_, oldest)) = self.order.first_key_value() else {
                break;
            };
            let oldest = oldest.clone();
            self.remove(&oldest);
        }
        let token = self.next_token();
        self.total += bytes.len();
        self.clock += 1;
        self.order.insert(self.clock, token.clone());
        self.by_file
            .entry(file_key.to_owned())
            .or_default()
            .push(token.clone());
        self.entries.insert(
            token.clone(),
            Entry {
                thumb: Thumb {
                    bytes: Arc::new(bytes),
                    mime,
                },
                file_key: file_key.to_owned(),
                used: self.clock,
            },
        );
        Some(token)
    }

    pub fn get(&mut self, token: &str) -> Option<Thumb> {
        let thumb = self.entries.get(token)?.thumb.clone();
        self.touch(token);
        Some(thumb)
    }

    pub fn evict_file(&mut self, file_key: &str) {
        for token in self.by_file.get(file_key).cloned().unwrap_or_default() {
            self.remove(&token);
        }
    }

    /// `folder_key` and the stored keys share the normalization of `path_key`.
    pub fn evict_folder(&mut self, folder_key: &str, recursive: bool) {
        let folder = folder_key.trim_end_matches('\\');
        let matches = |key: &str| {
            key.strip_prefix(folder)
                .and_then(|rest| rest.strip_prefix('\\'))
                .is_some_and(|rest| recursive || !rest.contains('\\'))
        };
        let files: Vec<_> = self
            .by_file
            .keys()
            .filter(|key| matches(key))
            .cloned()
            .collect();
        for file in files {
            self.evict_file(&file);
        }
    }

    pub fn clear_all(&mut self) {
        self.entries.clear();
        self.order.clear();
        self.by_file.clear();
        self.total = 0;
    }

    fn touch(&mut self, token: &str) {
        if let Some(entry) = self.entries.get_mut(token) {
            self.order.remove(&entry.used);
            self.clock += 1;
            entry.used = self.clock;
            self.order.insert(self.clock, token.to_owned());
        }
    }

    fn remove(&mut self, token: &str) {
        let Some(entry) = self.entries.remove(token) else {
            return;
        };
        self.total -= entry.thumb.bytes.len();
        self.order.remove(&entry.used);
        if let Some(tokens) = self.by_file.get_mut(&entry.file_key) {
            tokens.retain(|other| other != token);
            if tokens.is_empty() {
                self.by_file.remove(&entry.file_key);
            }
        }
    }

    // The counter guarantees uniqueness; the per-process hash keeps tokens from
    // a previous run from naming a different image.
    fn next_token(&mut self) -> String {
        self.issued += 1;
        let mut hasher = self.seed.build_hasher();
        hasher.write_u64(self.issued);
        format!("{:016x}{:x}", hasher.finish(), self.issued)
    }
}

/// Decodes the raster data URLs that the protocol may serve. SVG is excluded:
/// it stays a data URL, where it cannot act as a document of its own origin.
pub fn decode_data_url(url: &str) -> Option<(&'static str, Vec<u8>)> {
    let (header, data) = url.strip_prefix("data:")?.split_once(";base64,")?;
    let mime = match header {
        "image/png" => "image/png",
        "image/jpeg" => "image/jpeg",
        "image/webp" => "image/webp",
        "image/gif" => "image/gif",
        _ => return None,
    };
    Some((mime, STANDARD.decode(data).ok()?))
}

pub fn thumb_url(token: &str) -> String {
    format!("{URL_PREFIX}{token}")
}

/// Takes the image out of a successful preview reply, if it has one to serve.
pub fn image_payload(reply: &Value) -> Option<(&'static str, Vec<u8>)> {
    if reply["ok"] != true || reply["value"]["kind"] != "image" {
        return None;
    }
    decode_data_url(reply["value"]["dataUrl"].as_str()?)
}

pub fn replace_data_url(reply: &mut Value, token: &str) {
    if let Some(value) = reply["value"].as_object_mut() {
        value.remove("dataUrl");
        value.insert("thumbUrl".into(), thumb_url(token).into());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const MIB: usize = 1024 * 1024;

    #[test]
    fn default_store_evicts_least_recently_used_at_64_mib() {
        let mut store = ThumbStore::default();
        assert_eq!(store.limit, 64 * MIB);
        let tokens: Vec<_> = (0..4u8)
            .map(|i| {
                store
                    .insert(&format!("c:\\a\\{i}.png"), "image/png", vec![i; 16 * MIB])
                    .unwrap()
            })
            .collect();
        assert_eq!(store.total, 64 * MIB);
        // Reading the oldest image makes the second one the eviction candidate.
        assert!(store.get(&tokens[0]).is_some());
        store
            .insert("c:\\a\\next.png", "image/png", vec![9])
            .unwrap();
        assert_eq!(store.total, 48 * MIB + 1);
        assert!(store.get(&tokens[1]).is_none());
        for kept in [0, 2, 3] {
            assert!(store.get(&tokens[kept]).is_some());
        }
        assert!(!store.by_file.contains_key("c:\\a\\1.png"));
        assert_eq!(store.order.len(), store.entries.len());
    }

    #[test]
    fn oversized_and_empty_images_are_not_stored() {
        let mut store = ThumbStore::with_limit(4);
        let kept = store.insert("a", "image/png", vec![1; 4]).unwrap();
        assert!(store.insert("b", "image/png", vec![1; 5]).is_none());
        assert!(store.insert("b", "image/png", vec![]).is_none());
        assert!(store.get(&kept).is_some());
    }

    #[test]
    fn repeated_results_share_a_token_but_changed_pixels_do_not() {
        let mut store = ThumbStore::default();
        let first = store.insert("a", "image/png", vec![1, 2]).unwrap();
        assert_eq!(store.insert("a", "image/png", vec![1, 2]).unwrap(), first);
        assert_eq!(store.total, 2);
        let others = [
            store.insert("a", "image/png", vec![1, 3]).unwrap(),
            store.insert("a", "image/webp", vec![1, 2]).unwrap(),
            store.insert("b", "image/png", vec![1, 2]).unwrap(),
        ];
        assert!(others.iter().all(|token| *token != first));
        assert_eq!(store.entries.len(), 4);
        assert_eq!(store.get(&others[1]).unwrap().mime, "image/webp");
    }

    #[test]
    fn file_and_folder_eviction_respect_scope_boundaries() {
        let fill = || {
            let mut store = ThumbStore::default();
            for key in [
                "c:\\a\\1.png",
                "c:\\a\\sub\\2.png",
                "c:\\ab\\3.png",
                "c:\\4.png",
            ] {
                store.insert(key, "image/png", key.into()).unwrap();
            }
            store
        };
        let keys = |store: &ThumbStore| {
            let mut keys: Vec<_> = store.by_file.keys().cloned().collect();
            keys.sort();
            keys
        };
        let mut store = fill();
        store.evict_file("c:\\a\\1.png");
        assert_eq!(
            keys(&store),
            ["c:\\4.png", "c:\\a\\sub\\2.png", "c:\\ab\\3.png"]
        );
        let mut store = fill();
        store.evict_folder("c:\\a", false);
        assert_eq!(
            keys(&store),
            ["c:\\4.png", "c:\\a\\sub\\2.png", "c:\\ab\\3.png"]
        );
        let mut store = fill();
        store.evict_folder("c:\\a\\", true);
        assert_eq!(keys(&store), ["c:\\4.png", "c:\\ab\\3.png"]);
        let mut store = fill();
        store.evict_folder("c:\\", false);
        assert_eq!(keys(&store).len(), 3);
        store.evict_folder("c:\\", true);
        assert!(store.entries.is_empty() && store.order.is_empty());
        assert_eq!(store.total, 0);
        let mut store = fill();
        store.clear_all();
        assert!(store.entries.is_empty() && store.by_file.is_empty() && store.order.is_empty());
        assert_eq!(store.total, 0);
    }

    #[test]
    fn data_urls_decode_only_supported_raster_types() {
        for mime in ["image/png", "image/jpeg", "image/webp", "image/gif"] {
            assert_eq!(
                decode_data_url(&format!("data:{mime};base64,AAEC/w==")),
                Some((mime, vec![0, 1, 2, 255]))
            );
        }
        for url in [
            "data:image/svg+xml;base64,AAEC",
            "data:text/html;base64,AAEC",
            "data:image/png,AAEC",
            "data:image/png;charset=x;base64,AAEC",
            "data:image/png;base64,@@@@",
            "http://example.com/a.png",
        ] {
            assert_eq!(decode_data_url(url), None, "{url}");
        }
    }

    #[test]
    fn only_successful_image_replies_are_rewritten() {
        let url = "data:image/png;base64,AAEC";
        let mut reply =
            json!({"ok": true, "value": {"kind": "image", "dataUrl": url, "width": 10}});
        assert_eq!(image_payload(&reply), Some(("image/png", vec![0, 1, 2])));
        replace_data_url(&mut reply, "abc");
        assert_eq!(
            reply,
            json!({"ok": true, "value": {"kind": "image", "width": 10, "thumbUrl": "http://avthumb.localhost/t/abc"}})
        );
        assert_eq!(image_payload(&reply), None);
        for other in [
            json!({"ok": false, "value": {"kind": "image", "dataUrl": url}}),
            json!({"ok": true, "value": {"kind": "text", "dataUrl": url}}),
            json!({"ok": true, "value": null}),
        ] {
            assert_eq!(image_payload(&other), None);
        }
    }
}

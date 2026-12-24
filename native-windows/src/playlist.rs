use std::path::PathBuf;

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct Entry {
    pub label: String,
    keys: Vec<String>,
}

fn normalized(s: &str) -> String {
    s.trim().to_lowercase()
}

pub fn match_files(entries: &[Entry], tracks: &[PathBuf]) -> Vec<Option<usize>> {
    let mut index = std::collections::HashMap::new();
    for (i, path) in tracks.iter().enumerate() {
        if let Some(stem) = path.file_stem() {
            index
                .entry(normalized(&stem.to_string_lossy()))
                .and_modify(|slot| *slot = None)
                .or_insert(Some(i));
        }
    }
    entries
        .iter()
        .map(|entry| {
            entry
                .keys
                .iter()
                .find_map(|k| index.get(k))
                .copied()
                .flatten()
        })
        .collect()
}
// Treat all CSV cells as text. Never open a path or a URL from a playlist.
pub fn read(input: impl std::io::Read) -> Result<Vec<Entry>, String> {
    let mut csv = csv::ReaderBuilder::new()
        .flexible(true)
        .has_headers(false)
        .from_reader(input);
    let mut columns = None;
    let mut rows = vec![];
    for record in csv.records() {
        let r = record.map_err(|e| e.to_string())?;
        let col = |names: &[&str]| {
            r.iter()
                .position(|v| names.contains(&normalized(v).as_str()))
        };
        if columns.is_none() {
            let title = col(&[
                "title",
                "track name",
                "song title",
                "track title",
                "video title",
            ]);
            let id = col(&["video id", "video_id"]);
            if title.is_some() || id.is_some() {
                columns = Some((title, id, col(&["artist", "artists", "artist name"])))
            }
            continue;
        }
        let (title, id, artist) = columns.unwrap();
        let get = |i: Option<usize>| i.and_then(|j| r.get(j)).unwrap_or("").trim();
        let (t, v, a) = (get(title), get(id), get(artist));
        if t.is_empty() && v.is_empty() {
            continue;
        }
        let label = if t.is_empty() {
            v.to_owned()
        } else if a.is_empty() {
            t.to_owned()
        } else {
            format!("{a} - {t}")
        };
        let mut keys = vec![];
        if !v.is_empty() {
            keys.push(normalized(v))
        }
        if !t.is_empty() {
            keys.push(normalized(&label));
            if a.is_empty() {
                keys.push(normalized(t))
            }
        }
        rows.push(Entry { label, keys });
    }
    if rows.is_empty() {
        Err("No tracks found. Choose a playlist CSV with Video ID or Title.".into())
    } else {
        Ok(rows)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn import() {
        let p = read("Playlist ID,Name\nx,y\nVideo ID,Time Added\nabc,2020\n".as_bytes()).unwrap();
        assert_eq!(match_files(&p, &["abc.flac".into()])[0], Some(0));
    }
    #[test]
    fn duplicate() {
        let p = read("Title,Artist\n\"A, B\",C".as_bytes()).unwrap();
        assert_eq!(
            match_files(&p, &["C - A, B.mp3".into(), "C - A, B.wav".into()])[0],
            None
        );
    }
    #[test]
    fn no_paths() {
        assert!(read("URL\nfile:///etc/a".as_bytes()).is_err());
    }
}

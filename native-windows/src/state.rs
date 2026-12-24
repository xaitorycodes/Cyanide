use super::*;
use std::{fs, io};
pub fn root() -> io::Result<PathBuf> {
    let dir = PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or(io::ErrorKind::NotFound)?)
        .join("CyanideNativePreview");
    fs::create_dir_all(&dir)?;
    Ok(dir)
}
#[derive(serde::Serialize, serde::Deserialize)]
struct State {
    tracks: Vec<PathBuf>,
    liked: Vec<PathBuf>,
    playlist: Vec<playlist::Entry>,
    collapsed: bool,
    black: bool,
    volume: f64,
    repeat: bool,
    shuffle: bool,
}
impl App {
    pub fn restore(&mut self) -> io::Result<()> {
        self.load_from(root()?)
    }
    fn load_from(&mut self, dir: PathBuf) -> io::Result<()> {
        let file = dir.join("library.json");
        if !file.try_exists()? {
            return Ok(());
        }
        let saved: State = serde_json::from_reader(fs::File::open(file)?)?;
        self.shell.collapsed = saved.collapsed;
        self.shell.black = saved.black;
        self.shell.playlist = saved.playlist;
        let liked: std::collections::HashSet<_> = saved.liked.into_iter().collect();
        self.player
            .SetVolume(saved.volume.clamp(0., 1.))
            .map_err(io::Error::other)?;
        for path in saved.tracks {
            if !path.is_absolute() || !audio(&path) {
                continue;
            }
            let idx = self.tracks.len();
            let favorite = liked.contains(&path);
            self.enqueue(path, false).map_err(io::Error::other)?;
            if favorite && idx < self.tracks.len() {
                self.shell.liked.insert(idx);
            }
        }
        self.queue
            .SetAutoRepeatEnabled(saved.repeat)
            .map_err(io::Error::other)?;
        self.queue
            .SetShuffleEnabled(saved.shuffle)
            .map_err(io::Error::other)?;
        Ok(())
    }
    pub fn save_library(&self) -> io::Result<()> {
        self.write_to(root()?)
    }
    fn write_to(&self, dir: PathBuf) -> io::Result<()> {
        let state = State {
            tracks: self.tracks.clone(),
            liked: self
                .shell
                .liked
                .iter()
                .filter_map(|i| self.tracks.get(*i).cloned())
                .collect(),
            playlist: self.shell.playlist.clone(),
            collapsed: self.shell.collapsed,
            black: self.shell.black,
            volume: self.player.Volume().map_err(io::Error::other)?,
            repeat: self.queue.AutoRepeatEnabled().map_err(io::Error::other)?,
            shuffle: self.queue.ShuffleEnabled().map_err(io::Error::other)?,
        };
        let temp = dir.join(format!("library-{}.tmp", std::process::id()));
        fs::write(&temp, serde_json::to_vec(&state)?)?;
        fs::rename(temp, dir.join("library.json"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn library_roundtrip() {
        unsafe { RoInitialize(RO_INIT_SINGLETHREADED).unwrap() }
        let dir = std::env::temp_dir().join(format!(
            "cyanide-roundtrip-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        let mut a = App::new().unwrap();
        a.shell.black = true;
        a.shell.collapsed = true;
        a.enqueue(dir.join("test.flac"), false).unwrap();
        a.shell.liked.insert(0);
        a.shell.playlist = playlist::read("Title\ntest\n".as_bytes()).unwrap();
        a.write_to(dir.clone()).unwrap();
        a.write_to(dir.clone()).unwrap();
        let mut b = App::new().unwrap();
        b.load_from(dir.clone()).unwrap();
        assert_eq!(a.tracks, b.tracks);
        assert_eq!(a.shell.liked, b.shell.liked);
        assert!(b.shell.black && b.shell.collapsed);
        assert_eq!(b.shell.playlist[0].label, "test");
        assert!(
            b.player.PlaybackSession().unwrap().PlaybackState().unwrap() != crate::State::Playing
        );
        fs::remove_file(dir.join("library.json")).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}

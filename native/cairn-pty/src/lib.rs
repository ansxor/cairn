use std::collections::VecDeque;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use napi::bindgen_prelude::*;
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi_derive::napi;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};

#[derive(Clone, Debug)]
pub struct RingBuffer {
    data: VecDeque<u8>,
    capacity: usize,
}

impl RingBuffer {
    pub fn new(capacity: usize) -> Self {
        let capacity = capacity.max(1);
        Self {
            data: VecDeque::with_capacity(capacity.min(1024 * 1024)),
            capacity,
        }
    }

    pub fn push(&mut self, bytes: &[u8]) {
        if bytes.is_empty() || self.capacity == 0 {
            return;
        }
        if bytes.len() >= self.capacity {
            self.data.clear();
            let start = bytes.len() - self.capacity;
            self.data.extend(&bytes[start..]);
            return;
        }
        let overflow = (self.data.len() + bytes.len()).saturating_sub(self.capacity);
        if overflow > 0 {
            self.data.drain(..overflow);
        }
        self.data.extend(bytes);
    }

    pub fn snapshot(&self) -> String {
        let bytes: Vec<u8> = self.data.iter().copied().collect();
        String::from_utf8_lossy(&bytes).into_owned()
    }

    pub fn clear(&mut self) {
        self.data.clear();
    }

    pub fn len(&self) -> usize {
        self.data.len()
    }
}

fn decode_chunk(pending: &mut Vec<u8>, chunk: &[u8]) -> String {
    pending.extend_from_slice(chunk);
    match std::str::from_utf8(pending) {
        Ok(text) => {
            let owned = text.to_owned();
            pending.clear();
            owned
        }
        Err(error) => {
            let valid_up_to = error.valid_up_to();
            if error.error_len().is_none() && valid_up_to + 3 >= pending.len() {
                let owned = std::str::from_utf8(&pending[..valid_up_to])
                    .map(str::to_owned)
                    .unwrap_or_default();
                pending.drain(..valid_up_to);
                owned
            } else {
                let owned = String::from_utf8_lossy(pending).into_owned();
                pending.clear();
                owned
            }
        }
    }
}

fn err(error: impl std::fmt::Display) -> Error {
    Error::from_reason(error.to_string())
}

#[napi(object)]
pub struct EnvEntry {
    pub key: String,
    pub value: String,
}

#[napi(object)]
pub struct SpawnOptions {
    pub program: String,
    pub args: Option<Vec<String>>,
    pub cwd: String,
    pub env: Option<Vec<EnvEntry>>,
    pub cols: Option<u32>,
    pub rows: Option<u32>,
    pub scrollback: Option<u32>,
}

#[napi(object)]
pub struct ExitInfo {
    pub code: Option<u32>,
    pub signal: Option<String>,
    pub success: bool,
}

type SharedChild = Arc<Mutex<Box<dyn Child + Send + Sync>>>;
type SharedMaster = Arc<Mutex<Box<dyn MasterPty + Send>>>;
type SharedWriter = Arc<Mutex<Box<dyn Write + Send>>>;
type SharedScrollback = Arc<Mutex<RingBuffer>>;

#[napi]
pub struct PtySession {
    master: SharedMaster,
    writer: SharedWriter,
    child: SharedChild,
    scrollback: SharedScrollback,
    exited: Arc<AtomicBool>,
    pid: Option<u32>,
}

#[napi]
impl PtySession {
    #[napi(factory)]
    pub fn spawn(
        options: SpawnOptions,
        on_output: ThreadsafeFunction<String, Unknown<'static>, String, Status, false>,
        on_exit: ThreadsafeFunction<ExitInfo, Unknown<'static>, ExitInfo, Status, false>,
    ) -> Result<Self> {
        if options.program.trim().is_empty() {
            return Err(Error::from_reason("program must not be empty"));
        }
        let pty_system = native_pty_system();
        let size = PtySize {
            rows: options.rows.unwrap_or(32).clamp(1, u16::MAX as u32) as u16,
            cols: options.cols.unwrap_or(120).clamp(1, u16::MAX as u32) as u16,
            pixel_width: 0,
            pixel_height: 0,
        };
        let pair = pty_system.openpty(size).map_err(err)?;
        let mut command = CommandBuilder::new(&options.program);
        if !options.cwd.is_empty() {
            command.cwd(&options.cwd);
        }
        if let Some(args) = &options.args {
            for arg in args {
                command.arg(arg);
            }
        }
        if let Some(env) = &options.env {
            for entry in env {
                command.env(&entry.key, &entry.value);
            }
        }
        let child = pair.slave.spawn_command(command).map_err(err)?;
        drop(pair.slave);

        let reader = pair.master.try_clone_reader().map_err(err)?;
        let writer = pair.master.take_writer().map_err(err)?;
        let pid = child.process_id();
        let master: SharedMaster = Arc::new(Mutex::new(pair.master));
        let writer: SharedWriter = Arc::new(Mutex::new(writer));
        let child: SharedChild = Arc::new(Mutex::new(child));
        let scrollback: SharedScrollback = Arc::new(Mutex::new(RingBuffer::new(
            options.scrollback.unwrap_or(1024 * 1024) as usize,
        )));
        let exited = Arc::new(AtomicBool::new(false));

        let reader_scroll = scrollback.clone();
        let reader_thread = thread::Builder::new()
            .name("cairn-pty-reader".into())
            .spawn(move || {
                let mut reader = reader;
                let mut buffer = [0u8; 16 * 1024];
                let mut pending: Vec<u8> = Vec::new();
                loop {
                    match reader.read(&mut buffer) {
                        Ok(0) => break,
                        Ok(count) => {
                            let chunk = &buffer[..count];
                            if let Ok(mut ring) = reader_scroll.lock() {
                                ring.push(chunk);
                            }
                            let text = decode_chunk(&mut pending, chunk);
                            if !text.is_empty() {
                                let _ = on_output.call(text, ThreadsafeFunctionCallMode::NonBlocking);
                            }
                        }
                        Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                        Err(_) => break,
                    }
                }
                if !pending.is_empty() {
                    let text = String::from_utf8_lossy(&pending).into_owned();
                    let _ = on_output.call(text, ThreadsafeFunctionCallMode::NonBlocking);
                }
            })
            .map_err(err)?;

        let wait_child = child.clone();
        let wait_exited = exited.clone();
        let _wait_thread = thread::Builder::new()
            .name("cairn-pty-wait".into())
            .spawn(move || {
                let info = loop {
                    let status = {
                        let mut guard = match wait_child.lock() {
                            Ok(guard) => guard,
                            Err(_) => {
                                break ExitInfo {
                                    code: None,
                                    signal: None,
                                    success: false,
                                }
                            }
                        };
                        match guard.try_wait() {
                            Ok(Some(status)) => Some(status),
                            Ok(None) => None,
                            Err(_) => {
                                break ExitInfo {
                                    code: None,
                                    signal: None,
                                    success: false,
                                }
                            }
                        }
                    };
                    if let Some(status) = status {
                        break ExitInfo {
                            code: Some(status.exit_code()),
                            signal: status.signal().map(str::to_owned),
                            success: status.success(),
                        };
                    }
                    thread::sleep(Duration::from_millis(15));
                };
                wait_exited.store(true, Ordering::SeqCst);
                let _ = on_exit.call(info, ThreadsafeFunctionCallMode::NonBlocking);
            })
            .map_err(err)?;

        // Keep the reader alive until the PTY closes; the handle is owned by its thread.
        drop(reader_thread);

        Ok(Self {
            master,
            writer,
            child,
            scrollback,
            exited,
            pid,
        })
    }

    #[napi]
    pub fn write(&self, data: Either<String, Buffer>) -> Result<()> {
        let bytes = match &data {
            Either::A(text) => text.as_bytes(),
            Either::B(buffer) => buffer.as_ref(),
        };
        let mut writer = self
            .writer
            .lock()
            .map_err(|_| Error::from_reason("PTY writer lock poisoned"))?;
        writer.write_all(bytes).map_err(err)?;
        writer.flush().map_err(err)?;
        Ok(())
    }

    #[napi]
    pub fn resize(&self, cols: u32, rows: u32) -> Result<()> {
        let size = PtySize {
            rows: rows.clamp(1, u16::MAX as u32) as u16,
            cols: cols.clamp(1, u16::MAX as u32) as u16,
            pixel_width: 0,
            pixel_height: 0,
        };
        let master = self
            .master
            .lock()
            .map_err(|_| Error::from_reason("PTY master lock poisoned"))?;
        master.resize(size).map_err(err)?;
        Ok(())
    }

    #[napi]
    pub fn scrollback(&self) -> String {
        self.scrollback
            .lock()
            .map(|ring| ring.snapshot())
            .unwrap_or_default()
    }

    #[napi]
    pub fn clear(&self) {
        if let Ok(mut ring) = self.scrollback.lock() {
            ring.clear();
        }
    }

    #[napi]
    pub fn kill(&self) -> Result<()> {
        if self.exited.load(Ordering::SeqCst) {
            return Ok(());
        }
        let mut child = self
            .child
            .lock()
            .map_err(|_| Error::from_reason("PTY child lock poisoned"))?;
        let _ = child.kill();
        Ok(())
    }

    #[napi]
    pub fn alive(&self) -> bool {
        !self.exited.load(Ordering::SeqCst)
    }

    #[napi]
    pub fn pid(&self) -> Option<u32> {
        self.pid
    }
}

impl Drop for PtySession {
    fn drop(&mut self) {
        if !self.exited.load(Ordering::SeqCst) {
            if let Ok(mut child) = self.child.lock() {
                let _ = child.kill();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_buffer_wraps_and_preserves_tail() {
        let mut ring = RingBuffer::new(8);
        ring.push(b"abcdef");
        assert_eq!(ring.snapshot(), "abcdef");
        assert_eq!(ring.len(), 6);
        ring.push(b"ghij");
        assert_eq!(ring.snapshot(), "cdefghij");
        assert_eq!(ring.len(), 8);
        ring.push(b"0123456789");
        assert_eq!(ring.snapshot(), "23456789");
        ring.clear();
        assert_eq!(ring.snapshot(), "");
    }

    #[test]
    fn decode_chunk_preserves_split_multibyte_sequences() {
        let mut pending = Vec::new();
        let euro = "€".as_bytes();
        let first = decode_chunk(&mut pending, &euro[..1]);
        assert_eq!(first, "");
        let rest = &euro[1..];
        let second = decode_chunk(&mut pending, rest);
        assert_eq!(second, "€");
        assert!(pending.is_empty());
        let mixed = decode_chunk(&mut pending, b"ok\xff!");
        assert_eq!(mixed, "ok\u{fffd}!");
    }
}

use std::fmt;

/// Byte-offset span within a single Lityx source file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct Span {
    pub start: usize,
    pub end: usize,
    pub line: u32,
    pub col: u32,
}

impl Span {
    pub fn new(start: usize, end: usize, line: u32, col: u32) -> Self {
        Self { start, end, line, col }
    }

    pub fn merge(self, other: Span) -> Span {
        let (line, col) = if self.start <= other.start {
            (self.line, self.col)
        } else {
            (other.line, other.col)
        };
        Span {
            start: self.start.min(other.start),
            end: self.end.max(other.end),
            line,
            col,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Severity {
    Error,
    Warning,
    Note,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Diagnostic {
    pub severity: Severity,
    pub code: &'static str,
    pub message: String,
    pub span: Span,
    pub hint: Option<String>,
}

impl Diagnostic {
    pub fn error(code: &'static str, message: impl Into<String>, span: Span) -> Self {
        Self {
            severity: Severity::Error,
            code,
            message: message.into(),
            span,
            hint: None,
        }
    }

    pub fn warning(code: &'static str, message: impl Into<String>, span: Span) -> Self {
        Self {
            severity: Severity::Warning,
            code,
            message: message.into(),
            span,
            hint: None,
        }
    }

    pub fn with_hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = Some(hint.into());
        self
    }

    pub fn render(&self, file_name: &str, source: &str) -> String {
        let sev_label = match self.severity {
            Severity::Error => "\x1b[1;31merror\x1b[0m",
            Severity::Warning => "\x1b[1;33mwarning\x1b[0m",
            Severity::Note => "\x1b[1;36mnote\x1b[0m",
        };
        let mut out = format!(
            "{}[{}]: {}\n  \x1b[1;34m-->\x1b[0m {}:{}:{}\n",
            sev_label, self.code, self.message, file_name, self.span.line, self.span.col
        );

        if let Some(line_str) = source.lines().nth(self.span.line.saturating_sub(1) as usize) {
            let line_num = self.span.line.to_string();
            let pad = " ".repeat(line_num.len());
            let col_idx = self.span.col.saturating_sub(1) as usize;
            let caret_len = self.span.end.saturating_sub(self.span.start).max(1).min(64);
            let spaces = " ".repeat(col_idx.min(line_str.len()));
            let carets = "^".repeat(caret_len);

            out.push_str(&format!("  {} \x1b[1;34m|\x1b[0m\n", pad));
            out.push_str(&format!("  \x1b[1;34m{}\x1b[0m \x1b[1;34m|\x1b[0m {}\n", line_num, line_str));
            out.push_str(&format!("  {} \x1b[1;34m|\x1b[0m {}\x1b[1;31m{}\x1b[0m\n", pad, spaces, carets));
        }

        if let Some(hint) = &self.hint {
            out.push_str(&format!("  \x1b[1;36mhelp\x1b[0m: {}\n", hint));
        }
        out
    }
}

impl fmt::Display for Diagnostic {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "[{:?} {}] {} ({}:{})",
            self.severity, self.code, self.message, self.span.line, self.span.col
        )
    }
}

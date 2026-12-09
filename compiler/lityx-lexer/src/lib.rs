use lityx_span::{Diagnostic, Span};

#[derive(Debug, Clone, PartialEq)]
pub enum FStrTokenPart {
    Lit(String),
    Expr(String),
}

#[derive(Debug, Clone, PartialEq)]
pub enum TokenKind {
    // Module & Visibility Keywords
    Package,
    Import,
    From,
    As,
    Public,
    Export,

    // Declaration Keywords
    Let,
    Var,
    Const,
    Func,
    Struct,
    Enum,
    Type,
    Impl,
    Extern,

    // Control Flow Keywords
    If,
    Else,
    While,
    For,
    In,
    Loop,
    Match,
    Case,
    Default,
    Break,
    Continue,
    Return,
    Defer,

    // Low-Level & Memory Keywords
    Unsafe,
    Asm,
    Volatile,
    Union,
    Sizeof,
    Alignof,
    Cast,
    New,
    Delete,
    Null,
    SelfKw,

    // Logical English Keywords & Booleans
    And,
    Or,
    Not,
    True,
    False,

    // Primitive Type Keywords
    Mut,
    Void,

    // Identifiers & Literals
    Ident(String),
    IntLit(u64),
    FloatLit(f64),
    StringLit(String),
    FString(Vec<FStrTokenPart>),
    CharLit(char),

    // Punctuation & Delimiters
    LParen,    // (
    RParen,    // )
    LBrace,    // {
    RBrace,    // }
    LBracket,  // [
    RBracket,  // ]
    Comma,      // ,
    Colon,      // :
    ColonColon, // ::
    Semicolon,  // ;
    At,         // @
    Dot,        // .
    DotDot,     // ..
    DotDotEq,   // ..=
    Arrow,      // ->
    FatArrow,   // =>

    // Operators
    Plus,       // +
    Minus,      // -
    Star,       // *
    Slash,      // /
    Percent,    // %
    Eq,         // =
    EqEq,       // ==
    Bang,       // !
    BangEq,     // !=
    Lt,         // <
    LtEq,       // <=
    Gt,         // >
    GtEq,       // >=
    Amp,        // &
    AmpAmp,     // &&
    Pipe,       // |
    PipePipe,   // ||
    Caret,      // ^
    Tilde,      // ~
    Shl,        // <<
    Shr,        // >>
    PlusEq,     // +=
    MinusEq,    // -=
    StarEq,     // *=
    SlashEq,    // /=
    PercentEq,  // %=
    AmpEq,      // &=
    PipeEq,     // |=
    CaretEq,    // ^=
    ShlEq,      // <<=
    ShrEq,      // >>=
    QuestionQuestion, // ??

    Newline,
    Eof,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Token {
    pub kind: TokenKind,
    pub lexeme: String,
    pub span: Span,
}

pub struct Lexer<'a> {
    src: &'a str,
    bytes: &'a [u8],
    pos: usize,
    line: u32,
    col: u32,
    diagnostics: Vec<Diagnostic>,
}

impl<'a> Lexer<'a> {
    pub fn new(src: &'a str) -> Self {
        Self {
            src,
            bytes: src.as_bytes(),
            pos: 0,
            line: 1,
            col: 1,
            diagnostics: Vec::new(),
        }
    }

    pub fn tokenize(mut self) -> Result<Vec<Token>, Vec<Diagnostic>> {
        let mut tokens = Vec::with_capacity(self.src.len() / 5 + 16);
        let mut delim_stack: Vec<u8> = Vec::new();

        while !self.is_eof() {
            let b = self.peek();
            match b {
                b' ' | b'\t' | b'\r' => {
                    self.advance();
                }
                b'\n' => {
                    let span = self.point_span();
                    self.advance();
                    // Suppress newlines inside (...) or [...], but preserve them inside { ... } blocks
                    let in_paren_or_bracket = matches!(delim_stack.last().copied(), Some(b'(') | Some(b'['));
                    if !in_paren_or_bracket
                        && !matches!(
                            tokens.last().map(|t: &Token| &t.kind),
                            None | Some(TokenKind::Newline) | Some(TokenKind::LBrace)
                        )
                    {
                        tokens.push(Token {
                            kind: TokenKind::Newline,
                            lexeme: "\n".to_string(),
                            span,
                        });
                    }
                }
                b'/' if self.peek_at(1) == b'/' => {
                    while !self.is_eof() && self.peek() != b'\n' {
                        self.advance();
                    }
                }
                b'/' if self.peek_at(1) == b'*' => {
                    self.skip_block_comment();
                }
                b'f' if self.peek_at(1) == b'"' => {
                    if let Some(tok) = self.lex_fstring() {
                        tokens.push(tok);
                    }
                }
                b'"' => {
                    if let Some(tok) = self.lex_string() {
                        tokens.push(tok);
                    }
                }
                b'\'' => {
                    if let Some(tok) = self.lex_char() {
                        tokens.push(tok);
                    }
                }
                b'0'..=b'9' => {
                    tokens.push(self.lex_number());
                }
                b'a'..=b'z' | b'A'..=b'Z' | b'_' => {
                    tokens.push(self.lex_ident_or_keyword());
                }
                _ => {
                    let tok = self.lex_operator_or_punct(&mut delim_stack);
                    tokens.push(tok);
                }
            }
        }

        if let Some(last) = tokens.last() {
            if last.kind != TokenKind::Newline {
                tokens.push(Token {
                    kind: TokenKind::Newline,
                    lexeme: "\n".to_string(),
                    span: self.point_span(),
                });
            }
        }

        tokens.push(Token {
            kind: TokenKind::Eof,
            lexeme: String::new(),
            span: self.point_span(),
        });

        if self.diagnostics.is_empty() {
            Ok(tokens)
        } else {
            Err(self.diagnostics)
        }
    }

    fn is_eof(&self) -> bool {
        self.pos >= self.bytes.len()
    }

    fn peek(&self) -> u8 {
        if self.pos < self.bytes.len() {
            self.bytes[self.pos]
        } else {
            0
        }
    }

    fn peek_at(&self, offset: usize) -> u8 {
        self.bytes.get(self.pos + offset).copied().unwrap_or(0)
    }

    fn point_span(&self) -> Span {
        Span::new(self.pos, self.pos + 1, self.line, self.col)
    }

    fn advance(&mut self) -> u8 {
        if self.pos >= self.bytes.len() {
            return 0;
        }
        let b = self.bytes[self.pos];
        self.pos += 1;
        if b == b'\n' {
            self.line += 1;
            self.col = 1;
        } else {
            self.col += 1;
        }
        b
    }

    fn skip_block_comment(&mut self) {
        let start_span = self.point_span();
        self.advance(); // '/'
        self.advance(); // '*'
        let mut depth = 1usize;

        while !self.is_eof() && depth > 0 {
            if self.peek() == b'/' && self.peek_at(1) == b'*' {
                self.advance();
                self.advance();
                depth += 1;
            } else if self.peek() == b'*' && self.peek_at(1) == b'/' {
                self.advance();
                self.advance();
                depth -= 1;
            } else {
                self.advance();
            }
        }

        if depth > 0 {
            self.diagnostics.push(Diagnostic::error(
                "E0001",
                "Unterminated block comment",
                start_span,
            ));
        }
    }

    fn lex_string(&mut self) -> Option<Token> {
        let start = self.pos;
        let line = self.line;
        let col = self.col;
        self.advance(); // opening '"'
        let mut value = String::new();

        while !self.is_eof() && self.peek() != b'"' {
            let b = self.peek();
            if b == b'\n' {
                self.diagnostics.push(Diagnostic::error(
                    "E0002",
                    "Unterminated string literal",
                    Span::new(start, self.pos, line, col),
                ));
                return None;
            }
            if b == b'\\' {
                self.advance();
                match self.advance() {
                    b'n' => value.push('\n'),
                    b'r' => value.push('\r'),
                    b't' => value.push('\t'),
                    b'\\' => value.push('\\'),
                    b'"' => value.push('"'),
                    b'0' => value.push('\0'),
                    b'x' => {
                        let d1 = self.advance();
                        let d2 = self.advance();
                        let hex = [d1 as char, d2 as char].iter().collect::<String>();
                        if let Ok(byte_val) = u8::from_str_radix(&hex, 16) {
                            value.push(byte_val as char);
                        } else {
                            self.diagnostics.push(Diagnostic::error(
                                "E0003",
                                format!("Invalid hex escape '\\x{}'", hex),
                                Span::new(start, self.pos, line, col),
                            ));
                        }
                    }
                    b'u' if self.peek() == b'{' => {
                        self.advance(); // '{'
                        let mut hex = String::new();
                        while !self.is_eof() && self.peek() != b'}' && hex.len() < 8 {
                            hex.push(self.advance() as char);
                        }
                        if self.peek() == b'}' {
                            self.advance();
                        }
                        if let Some(ch) = u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32) {
                            value.push(ch);
                        } else {
                            self.diagnostics.push(Diagnostic::error(
                                "E0003",
                                format!("Invalid unicode escape '\\u{{{}}}'", hex),
                                Span::new(start, self.pos, line, col),
                            ));
                        }
                    }
                    other => {
                        self.diagnostics.push(Diagnostic::error(
                            "E0003",
                            format!("Unknown escape sequence '\\{}'", other as char),
                            Span::new(start, self.pos, line, col),
                        ));
                    }
                }
            } else {
                let ch = self.src[self.pos..].chars().next().unwrap();
                for _ in 0..ch.len_utf8() {
                    self.advance();
                }
                value.push(ch);
            }
        }

        if self.is_eof() {
            self.diagnostics.push(Diagnostic::error(
                "E0002",
                "Unterminated string literal",
                Span::new(start, self.pos, line, col),
            ));
            return None;
        }

        self.advance(); // closing '"'
        let end = self.pos;
        Some(Token {
            kind: TokenKind::StringLit(value),
            lexeme: self.src[start..end].to_string(),
            span: Span::new(start, end, line, col),
        })
    }

    fn lex_fstring(&mut self) -> Option<Token> {
        let start = self.pos;
        let line = self.line;
        let col = self.col;
        self.advance(); // 'f'
        self.advance(); // '"'
        let mut parts = Vec::new();
        let mut lit = String::new();
        let mut closed = false;

        while !self.is_eof() {
            let b = self.peek();
            if b == b'"' {
                self.advance();
                closed = true;
                break;
            }
            if b == b'\\' {
                self.advance();
                match self.advance() {
                    b'n' => lit.push('\n'),
                    b'r' => lit.push('\r'),
                    b't' => lit.push('\t'),
                    b'\\' => lit.push('\\'),
                    b'"' => lit.push('"'),
                    b'0' => lit.push('\0'),
                    b'{' => lit.push('{'),
                    b'}' => lit.push('}'),
                    other => lit.push(other as char),
                }
            } else if b == b'{' {
                if self.peek_at(1) == b'{' {
                    lit.push('{');
                    self.advance();
                    self.advance();
                    continue;
                }
                if !lit.is_empty() {
                    parts.push(FStrTokenPart::Lit(std::mem::take(&mut lit)));
                }
                self.advance(); // '{'
                let expr_start = self.pos;
                let mut depth = 1usize;
                let mut in_str: u8 = 0;
                while !self.is_eof() && depth > 0 {
                    let eb = self.peek();
                    if in_str != 0 {
                        if eb == b'\\' {
                            self.advance();
                            self.advance();
                            continue;
                        }
                        if eb == in_str {
                            in_str = 0;
                        }
                        self.advance();
                    } else if eb == b'"' || eb == b'\'' {
                        in_str = eb;
                        self.advance();
                    } else if eb == b'{' {
                        depth += 1;
                        self.advance();
                    } else if eb == b'}' {
                        depth -= 1;
                        if depth == 0 {
                            break;
                        }
                        self.advance();
                    } else {
                        self.advance();
                    }
                }
                if depth != 0 {
                    self.diagnostics.push(Diagnostic::error(
                        "E0002",
                        "Unterminated interpolation in f-string",
                        Span::new(start, self.pos, line, col),
                    ));
                    return None;
                }
                let raw = self.src[expr_start..self.pos].to_string();
                self.advance(); // '}'
                parts.push(FStrTokenPart::Expr(raw));
            } else if b == b'}' && self.peek_at(1) == b'}' {
                lit.push('}');
                self.advance();
                self.advance();
            } else {
                let ch = self.src[self.pos..].chars().next().unwrap();
                for _ in 0..ch.len_utf8() {
                    self.advance();
                }
                lit.push(ch);
            }
        }

        if !closed {
            self.diagnostics.push(Diagnostic::error(
                "E0002",
                "Unterminated f-string literal",
                Span::new(start, self.pos, line, col),
            ));
            return None;
        }
        if !lit.is_empty() {
            parts.push(FStrTokenPart::Lit(lit));
        }
        let end = self.pos;
        Some(Token {
            kind: TokenKind::FString(parts),
            lexeme: self.src[start..end].to_string(),
            span: Span::new(start, end, line, col),
        })
    }

    fn lex_char(&mut self) -> Option<Token> {
        let start = self.pos;
        let line = self.line;
        let col = self.col;
        self.advance(); // '\''
        let ch = if self.peek() == b'\\' {
            self.advance();
            match self.advance() {
                b'n' => '\n',
                b'r' => '\r',
                b't' => '\t',
                b'\\' => '\\',
                b'\'' => '\'',
                b'0' => '\0',
                b'x' => {
                    let d1 = self.advance();
                    let d2 = self.advance();
                    let hex = [d1 as char, d2 as char].iter().collect::<String>();
                    u8::from_str_radix(&hex, 16).unwrap_or(0) as char
                }
                other => other as char,
            }
        } else {
            let c = self.src[self.pos..].chars().next().unwrap_or('\0');
            for _ in 0..c.len_utf8() {
                self.advance();
            }
            c
        };

        if self.peek() != b'\'' {
            self.diagnostics.push(Diagnostic::error(
                "E0004",
                "Unterminated character literal",
                Span::new(start, self.pos, line, col),
            ));
            return None;
        }
        self.advance();
        let end = self.pos;
        Some(Token {
            kind: TokenKind::CharLit(ch),
            lexeme: self.src[start..end].to_string(),
            span: Span::new(start, end, line, col),
        })
    }

    fn lex_number(&mut self) -> Token {
        let start = self.pos;
        let line = self.line;
        let col = self.col;

        // Hex, binary, octal prefixes
        if self.peek() == b'0' && matches!(self.peek_at(1), b'x' | b'X' | b'b' | b'B' | b'o' | b'O') {
            self.advance();
            let base_char = self.advance();
            let radix = match base_char {
                b'x' | b'X' => 16,
                b'b' | b'B' => 2,
                _ => 8,
            };
            let mut digits = String::new();
            while !self.is_eof() {
                let c = self.peek();
                if c == b'_' {
                    self.advance();
                    continue;
                }
                if (c as char).is_digit(radix) {
                    digits.push(c as char);
                    self.advance();
                } else {
                    break;
                }
            }
            let end = self.pos;
            let val = u64::from_str_radix(&digits, radix).unwrap_or_else(|_| {
                self.diagnostics.push(Diagnostic::error(
                    "E0005",
                    "Invalid integer literal",
                    Span::new(start, end, line, col),
                ));
                0
            });
            return Token {
                kind: TokenKind::IntLit(val),
                lexeme: self.src[start..end].to_string(),
                span: Span::new(start, end, line, col),
            };
        }

        let mut is_float = false;
        while !self.is_eof() && (self.peek().is_ascii_digit() || self.peek() == b'_') {
            self.advance();
        }
        if self.peek() == b'.' && self.peek_at(1).is_ascii_digit() {
            is_float = true;
            self.advance();
            while !self.is_eof() && (self.peek().is_ascii_digit() || self.peek() == b'_') {
                self.advance();
            }
        }
        if matches!(self.peek(), b'e' | b'E')
            && (self.peek_at(1).is_ascii_digit()
                || (matches!(self.peek_at(1), b'+' | b'-') && self.peek_at(2).is_ascii_digit()))
        {
            is_float = true;
            self.advance();
            if matches!(self.peek(), b'+' | b'-') {
                self.advance();
            }
            while !self.is_eof() && (self.peek().is_ascii_digit() || self.peek() == b'_') {
                self.advance();
            }
        }

        let end = self.pos;
        let lexeme = self.src[start..end].to_string();
        let clean = lexeme.replace('_', "");
        let span = Span::new(start, end, line, col);

        if is_float {
            let val = clean.parse::<f64>().unwrap_or_else(|_| {
                self.diagnostics
                    .push(Diagnostic::error("E0006", "Invalid float literal", span));
                0.0
            });
            Token {
                kind: TokenKind::FloatLit(val),
                lexeme,
                span,
            }
        } else {
            let val = clean.parse::<u64>().unwrap_or_else(|_| {
                self.diagnostics
                    .push(Diagnostic::error("E0005", "Integer literal overflow", span));
                0
            });
            Token {
                kind: TokenKind::IntLit(val),
                lexeme,
                span,
            }
        }
    }

    fn lex_ident_or_keyword(&mut self) -> Token {
        let start = self.pos;
        let line = self.line;
        let col = self.col;

        while !self.is_eof() && (self.peek().is_ascii_alphanumeric() || self.peek() == b'_') {
            self.advance();
        }

        let end = self.pos;
        let lexeme = &self.src[start..end];
        let kind = match lexeme {
            "package" => TokenKind::Package,
            "import" => TokenKind::Import,
            "from" => TokenKind::From,
            "as" => TokenKind::As,
            "public" => TokenKind::Public,
            "export" => TokenKind::Export,
            "let" => TokenKind::Let,
            "var" => TokenKind::Var,
            "const" => TokenKind::Const,
            "func" => TokenKind::Func,
            "struct" => TokenKind::Struct,
            "enum" => TokenKind::Enum,
            "type" => TokenKind::Type,
            "impl" => TokenKind::Impl,
            "extern" => TokenKind::Extern,
            "if" => TokenKind::If,
            "else" => TokenKind::Else,
            "while" => TokenKind::While,
            "for" => TokenKind::For,
            "in" => TokenKind::In,
            "loop" => TokenKind::Loop,
            "match" => TokenKind::Match,
            "case" => TokenKind::Case,
            "default" => TokenKind::Default,
            "break" => TokenKind::Break,
            "continue" => TokenKind::Continue,
            "return" => TokenKind::Return,
            "defer" => TokenKind::Defer,
            "unsafe" => TokenKind::Unsafe,
            "asm" => TokenKind::Asm,
            "volatile" => TokenKind::Volatile,
            "union" => TokenKind::Union,
            "sizeof" => TokenKind::Sizeof,
            "alignof" => TokenKind::Alignof,
            "cast" => TokenKind::Cast,
            "new" => TokenKind::New,
            "delete" => TokenKind::Delete,
            "null" => TokenKind::Null,
            "self" => TokenKind::SelfKw,
            "and" => TokenKind::And,
            "or" => TokenKind::Or,
            "not" => TokenKind::Not,
            "true" => TokenKind::True,
            "false" => TokenKind::False,
            "mut" => TokenKind::Mut,
            "void" => TokenKind::Void,
            _ => TokenKind::Ident(lexeme.to_string()),
        };

        Token {
            kind,
            lexeme: lexeme.to_string(),
            span: Span::new(start, end, line, col),
        }
    }

    fn lex_operator_or_punct(&mut self, delim_stack: &mut Vec<u8>) -> Token {
        let start = self.pos;
        let line = self.line;
        let col = self.col;
        let b = self.advance();
        let next = self.peek();

        let kind = match (b, next) {
            (b'(', _) => {
                delim_stack.push(b'(');
                TokenKind::LParen
            }
            (b')', _) => {
                if delim_stack.last().copied() == Some(b'(') {
                    delim_stack.pop();
                }
                TokenKind::RParen
            }
            (b'[', _) => {
                delim_stack.push(b'[');
                TokenKind::LBracket
            }
            (b']', _) => {
                if delim_stack.last().copied() == Some(b'[') {
                    delim_stack.pop();
                }
                TokenKind::RBracket
            }
            (b'{', _) => {
                delim_stack.push(b'{');
                TokenKind::LBrace
            }
            (b'}', _) => {
                if delim_stack.last().copied() == Some(b'{') {
                    delim_stack.pop();
                }
                TokenKind::RBrace
            }
            (b',', _) => TokenKind::Comma,
            (b':', b':') => {
                self.advance();
                TokenKind::ColonColon
            }
            (b':', _) => TokenKind::Colon,
            (b';', _) => TokenKind::Semicolon,
            (b'.', b'.') => {
                self.advance();
                if self.peek() == b'=' {
                    self.advance();
                    TokenKind::DotDotEq
                } else {
                    TokenKind::DotDot
                }
            }
            (b'.', _) => TokenKind::Dot,
            (b'-', b'>') => {
                self.advance();
                TokenKind::Arrow
            }
            (b'-', b'=') => {
                self.advance();
                TokenKind::MinusEq
            }
            (b'-', _) => TokenKind::Minus,
            (b'+', b'=') => {
                self.advance();
                TokenKind::PlusEq
            }
            (b'+', _) => TokenKind::Plus,
            (b'*', b'=') => {
                self.advance();
                TokenKind::StarEq
            }
            (b'*', _) => TokenKind::Star,
            (b'/', b'=') => {
                self.advance();
                TokenKind::SlashEq
            }
            (b'/', _) => TokenKind::Slash,
            (b'%', b'=') => {
                self.advance();
                TokenKind::PercentEq
            }
            (b'%', _) => TokenKind::Percent,
            (b'=', b'>') => {
                self.advance();
                TokenKind::FatArrow
            }
            (b'=', b'=') => {
                self.advance();
                TokenKind::EqEq
            }
            (b'=', _) => TokenKind::Eq,
            (b'!', b'=') => {
                self.advance();
                TokenKind::BangEq
            }
            (b'!', _) => TokenKind::Bang,
            (b'<', b'<') => {
                self.advance();
                if self.peek() == b'=' {
                    self.advance();
                    TokenKind::ShlEq
                } else {
                    TokenKind::Shl
                }
            }
            (b'<', b'=') => {
                self.advance();
                TokenKind::LtEq
            }
            (b'<', _) => TokenKind::Lt,
            (b'>', b'>') => {
                self.advance();
                if self.peek() == b'=' {
                    self.advance();
                    TokenKind::ShrEq
                } else {
                    TokenKind::Shr
                }
            }
            (b'>', b'=') => {
                self.advance();
                TokenKind::GtEq
            }
            (b'>', _) => TokenKind::Gt,
            (b'&', b'&') => {
                self.advance();
                TokenKind::AmpAmp
            }
            (b'&', b'=') => {
                self.advance();
                TokenKind::AmpEq
            }
            (b'&', _) => TokenKind::Amp,
            (b'|', b'|') => {
                self.advance();
                TokenKind::PipePipe
            }
            (b'|', b'=') => {
                self.advance();
                TokenKind::PipeEq
            }
            (b'|', _) => TokenKind::Pipe,
            (b'^', b'=') => {
                self.advance();
                TokenKind::CaretEq
            }
            (b'^', _) => TokenKind::Caret,
            (b'~', _) => TokenKind::Tilde,
            (b'@', _) => TokenKind::At,
            (b'?', b'?') => {
                self.advance();
                TokenKind::QuestionQuestion
            }
            _ => {
                self.diagnostics.push(Diagnostic::error(
                    "E0007",
                    format!("Unexpected character '{}'", b as char),
                    Span::new(start, self.pos, line, col),
                ));
                TokenKind::Semicolon
            }
        };

        let end = self.pos;
        Token {
            kind,
            lexeme: self.src[start..end].to_string(),
            span: Span::new(start, end, line, col),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lexes_hello_world_program() {
        let src = r#"
package core.modules.test

import std.io

print("Hello, World!")
"#;
        let tokens = Lexer::new(src).tokenize().expect("lexing failed");
        assert!(matches!(tokens[0].kind, TokenKind::Package));
        assert!(matches!(&tokens[1].kind, TokenKind::Ident(s) if s == "core"));
        assert!(tokens.iter().any(|t| matches!(t.kind, TokenKind::Import)));
        assert!(tokens
            .iter()
            .any(|t| matches!(&t.kind, TokenKind::StringLit(s) if s == "Hello, World!")));
    }

    #[test]
    fn lexes_hex_binary_and_nested_comments() {
        let src = "/* outer /* inner */ outer */ let mask: u32 = 0xFF_00 | 0b1010\n";
        let tokens = Lexer::new(src).tokenize().expect("lexing failed");
        assert!(tokens.iter().any(|t| matches!(t.kind, TokenKind::IntLit(0xFF00))));
        assert!(tokens.iter().any(|t| matches!(t.kind, TokenKind::IntLit(0b1010))));
    }

    #[test]
    fn lexes_paths_compound_bitwise_and_escapes() {
        let src = r#"let x = Instant::now(); flags |= 0x01; flags <<= 2; let s = "\x1b[31m\u{2713}";"#;
        let tokens = Lexer::new(src).tokenize().expect("lexing failed");
        assert!(tokens.iter().any(|t| matches!(t.kind, TokenKind::ColonColon)));
        assert!(tokens.iter().any(|t| matches!(t.kind, TokenKind::PipeEq)));
        assert!(tokens.iter().any(|t| matches!(t.kind, TokenKind::ShlEq)));
        assert!(tokens
            .iter()
            .any(|t| matches!(&t.kind, TokenKind::StringLit(s) if s == "\x1b[31m\u{2713}")));
    }
}

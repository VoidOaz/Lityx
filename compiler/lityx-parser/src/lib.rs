use lityx_ast::*;
use lityx_lexer::{FStrTokenPart, Lexer, Token, TokenKind};
use lityx_span::{Diagnostic, Span};

pub struct Parser {
    tokens: Vec<Token>,
    pos: usize,
    diagnostics: Vec<Diagnostic>,
}

impl Parser {
    pub fn new(tokens: Vec<Token>) -> Self {
        Self {
            tokens,
            pos: 0,
            diagnostics: Vec::new(),
        }
    }

    pub fn parse_module(mut self) -> Result<Module, Vec<Diagnostic>> {
        self.skip_separators();
        let start_span = self.current_span();

        let package = self.parse_package_decl();
        self.skip_separators();

        let mut imports = Vec::new();
        while matches!(self.peek_kind(), TokenKind::Import | TokenKind::From) {
            if let Some(imp) = self.parse_import_decl() {
                imports.push(imp);
            }
            self.skip_separators();
        }

        let mut items = Vec::new();
        while !self.is_eof() {
            if let Some(item) = self.parse_top_level_item() {
                items.push(item);
            } else {
                self.synchronize();
            }
            self.skip_separators();
        }

        if self.diagnostics.is_empty() {
            Ok(Module {
                package,
                imports,
                items,
                span: start_span.merge(self.current_span()),
            })
        } else {
            Err(self.diagnostics)
        }
    }

    fn is_eof(&self) -> bool {
        matches!(self.peek_kind(), TokenKind::Eof)
    }

    fn peek(&self) -> &Token {
        self.tokens.get(self.pos).unwrap_or_else(|| self.tokens.last().unwrap())
    }

    fn peek_kind(&self) -> &TokenKind {
        &self.peek().kind
    }

    fn peek_next_kind(&self) -> &TokenKind {
        self.tokens
            .get(self.pos + 1)
            .map(|t| &t.kind)
            .unwrap_or(&TokenKind::Eof)
    }

    fn current_span(&self) -> Span {
        self.peek().span
    }

    fn advance(&mut self) -> Token {
        let tok = self.peek().clone();
        if !matches!(tok.kind, TokenKind::Eof) {
            self.pos += 1;
        }
        tok
    }

    fn skip_separators(&mut self) {
        while matches!(self.peek_kind(), TokenKind::Newline | TokenKind::Semicolon) {
            self.advance();
        }
    }

    fn expect_stmt_end(&mut self) {
        if matches!(
            self.peek_kind(),
            TokenKind::Newline | TokenKind::Semicolon | TokenKind::RBrace | TokenKind::Eof
        ) {
            while matches!(self.peek_kind(), TokenKind::Newline | TokenKind::Semicolon) {
                self.advance();
            }
        } else {
            let span = self.current_span();
            self.diagnostics.push(Diagnostic::error(
                "E0101",
                format!("Expected end of statement, found '{}'", self.peek().lexeme),
                span,
            ));
        }
    }

    fn expect_ident(&mut self, context: &str) -> Option<(String, Span)> {
        let tok = self.peek().clone();
        if let TokenKind::Ident(name) = tok.kind {
            self.advance();
            Some((name, tok.span))
        } else {
            self.diagnostics.push(Diagnostic::error(
                "E0102",
                format!("Expected identifier for {}, found '{}'", context, tok.lexeme),
                tok.span,
            ));
            None
        }
    }

    fn expect_member(&mut self, context: &str) -> Option<(String, Span)> {
        let tok = self.peek().clone();
        match tok.kind {
            TokenKind::Ident(name) => {
                self.advance();
                Some((name, tok.span))
            }
            TokenKind::New => {
                self.advance();
                Some(("new".to_string(), tok.span))
            }
            _ => {
                self.diagnostics.push(Diagnostic::error(
                    "E0102",
                    format!("Expected identifier for {}, found '{}'", context, tok.lexeme),
                    tok.span,
                ));
                None
            }
        }
    }

    fn consume(&mut self, expected: &TokenKind, msg: &str) -> Option<Token> {
        if std::mem::discriminant(self.peek_kind()) == std::mem::discriminant(expected) {
            Some(self.advance())
        } else {
            let tok = self.peek().clone();
            self.diagnostics.push(Diagnostic::error(
                "E0103",
                format!("{}; found '{}'", msg, tok.lexeme),
                tok.span,
            ));
            None
        }
    }

    fn synchronize(&mut self) {
        while !self.is_eof() {
            if matches!(self.peek_kind(), TokenKind::Newline | TokenKind::Semicolon) {
                self.advance();
                return;
            }
            if matches!(
                self.peek_kind(),
                TokenKind::Func
                    | TokenKind::Struct
                    | TokenKind::Enum
                    | TokenKind::Impl
                    | TokenKind::Let
                    | TokenKind::Var
                    | TokenKind::Const
                    | TokenKind::Public
                    | TokenKind::RBrace
            ) {
                return;
            }
            self.advance();
        }
    }

    fn parse_dotted_path(&mut self) -> Option<(Vec<String>, Span)> {
        let (first, mut span) = self.expect_ident("module path")?;
        let mut parts = vec![first];
        while matches!(self.peek_kind(), TokenKind::Dot) {
            self.advance();
            let (seg, seg_span) = self.expect_ident("package segment")?;
            span = span.merge(seg_span);
            parts.push(seg);
        }
        Some((parts, span))
    }

    fn parse_import_path(&mut self) -> Option<(Vec<String>, Span)> {
        let (first, mut span) = self.expect_ident("module path")?;
        let mut parts = vec![first];
        while matches!(self.peek_kind(), TokenKind::Dot | TokenKind::Colon) {
            self.advance();
            let (seg, seg_span) = self.expect_ident("module segment")?;
            span = span.merge(seg_span);
            parts.push(seg);
        }
        Some((parts, span))
    }

    fn parse_package_decl(&mut self) -> PackageDecl {
        if !matches!(self.peek_kind(), TokenKind::Package) {
            let span = self.current_span();
            self.diagnostics.push(
                Diagnostic::error(
                    "E0104",
                    "Every Lityx file must start with a `package` declaration",
                    span,
                )
                .with_hint("Add e.g. `package core.modules.main` at the top of the file"),
            );
            return PackageDecl {
                path: vec!["unnamed".to_string()],
                span,
            };
        }

        let pkg_tok = self.advance();
        let (path, end_span) = self.parse_dotted_path().unwrap_or((vec![], pkg_tok.span));
        self.expect_stmt_end();
        PackageDecl {
            path,
            span: pkg_tok.span.merge(end_span),
        }
    }

    fn parse_import_decl(&mut self) -> Option<ImportDecl> {
        let start = self.current_span();
        if matches!(self.peek_kind(), TokenKind::Import) {
            self.advance();
            let (path, mut end_span) = self.parse_import_path()?;
            let alias = if matches!(self.peek_kind(), TokenKind::As) {
                self.advance();
                let (a, s) = self.expect_ident("import alias")?;
                end_span = s;
                Some(a)
            } else {
                None
            };
            self.expect_stmt_end();
            Some(ImportDecl {
                path,
                alias,
                symbols: None,
                span: start.merge(end_span),
            })
        } else {
            // `from std.math import sqrt, abs` or `from std:aimath import ...`
            self.advance(); // `from`
            let (path, _) = self.parse_import_path()?;
            self.consume(&TokenKind::Import, "Expected `import` after module path")?;
            let mut symbols = Vec::new();
            let (first_sym, mut end_span) = self.expect_ident("imported symbol")?;
            symbols.push(first_sym);
            while matches!(self.peek_kind(), TokenKind::Comma) {
                self.advance();
                let (sym, s) = self.expect_ident("imported symbol")?;
                end_span = s;
                symbols.push(sym);
            }
            self.expect_stmt_end();
            Some(ImportDecl {
                path,
                alias: None,
                symbols: Some(symbols),
                span: start.merge(end_span),
            })
        }
    }

    fn parse_attributes(&mut self) -> Vec<Attribute> {
        let mut attrs = Vec::new();
        while matches!(self.peek_kind(), TokenKind::At) {
            let start = self.advance().span;
            if let Some((name, mut end_span)) = self.expect_ident("attribute name") {
                let arg = if matches!(self.peek_kind(), TokenKind::LParen) {
                    self.advance();
                    let val = match self.peek_kind().clone() {
                        TokenKind::StringLit(s) => {
                            end_span = self.advance().span;
                            Some(s)
                        }
                        TokenKind::IntLit(n) => {
                            end_span = self.advance().span;
                            Some(n.to_string())
                        }
                        TokenKind::Ident(id) => {
                            end_span = self.advance().span;
                            Some(id)
                        }
                        _ => None,
                    };
                    if let Some(rp) = self.consume(&TokenKind::RParen, "Expected `)` after attribute argument") {
                        end_span = rp.span;
                    }
                    val
                } else {
                    None
                };
                attrs.push(Attribute {
                    name,
                    arg,
                    span: start.merge(end_span),
                });
            }
            self.skip_separators();
        }
        attrs
    }

    fn parse_top_level_item(&mut self) -> Option<TopLevelItem> {
        let attributes = self.parse_attributes();
        let is_public = if matches!(self.peek_kind(), TokenKind::Public | TokenKind::Export) {
            self.advance();
            true
        } else {
            false
        };

        match self.peek_kind() {
            TokenKind::Func => self.parse_function(is_public, attributes).map(TopLevelItem::Function),
            TokenKind::Extern => self.parse_extern_func().map(TopLevelItem::ExternFunc),
            TokenKind::Struct => self.parse_struct(is_public, attributes).map(TopLevelItem::Struct),
            TokenKind::Union => self.parse_union(is_public, attributes).map(TopLevelItem::Union),
            TokenKind::Enum => self.parse_enum(is_public).map(TopLevelItem::Enum),
            TokenKind::Impl => self.parse_impl().map(TopLevelItem::Impl),
            TokenKind::Type => self.parse_type_alias(is_public).map(TopLevelItem::TypeAlias),
            TokenKind::Const => self.parse_const(is_public).map(TopLevelItem::Const),
            _ => {
                if is_public {
                    let span = self.current_span();
                    self.diagnostics.push(Diagnostic::error(
                        "E0105",
                        "`public` modifier is only valid on declarations",
                        span,
                    ));
                }
                self.parse_stmt().map(TopLevelItem::Stmt)
            }
        }
    }

    fn parse_function(&mut self, is_public: bool, attributes: Vec<Attribute>) -> Option<FunctionDecl> {
        let start = self.advance().span; // `func`
        let (name, _) = self.expect_member("function name")?;
        let params = self.parse_param_list()?;
        let return_type = if matches!(self.peek_kind(), TokenKind::Arrow) {
            self.advance();
            Some(self.parse_type()?)
        } else {
            None
        };
        let body = self.parse_block()?;
        let span = start.merge(body.span);
        Some(FunctionDecl {
            attributes,
            is_public,
            name,
            params,
            return_type,
            body,
            span,
        })
    }

    fn parse_extern_func(&mut self) -> Option<ExternFuncDecl> {
        let start = self.advance().span; // `extern`
        let abi = if let TokenKind::StringLit(s) = self.peek_kind().clone() {
            self.advance();
            s
        } else {
            "C".to_string()
        };
        self.consume(&TokenKind::Func, "Expected `func` after `extern`")?;
        let (name, _) = self.expect_ident("extern function name")?;
        let params = self.parse_param_list()?;
        let (return_type, end_span) = if matches!(self.peek_kind(), TokenKind::Arrow) {
            self.advance();
            let ty = self.parse_type()?;
            let s = ty.span;
            (Some(ty), s)
        } else {
            (None, self.current_span())
        };
        self.expect_stmt_end();
        Some(ExternFuncDecl {
            abi,
            name,
            params,
            return_type,
            span: start.merge(end_span),
        })
    }

    fn parse_param_list(&mut self) -> Option<Vec<Param>> {
        self.consume(&TokenKind::LParen, "Expected `(` for parameter list")?;
        let mut params = Vec::new();
        while !matches!(self.peek_kind(), TokenKind::RParen | TokenKind::Eof) {
            let p_start = self.current_span();
            let name = if matches!(self.peek_kind(), TokenKind::SelfKw) {
                self.advance();
                "self".to_string()
            } else {
                self.expect_ident("parameter name")?.0
            };
            self.consume(&TokenKind::Colon, "Expected `:` after parameter name")?;
            let ty = self.parse_type()?;
            let mut p_end = ty.span;
            let default_expr = if matches!(self.peek_kind(), TokenKind::Eq) {
                self.advance();
                let def = self.parse_expr(0)?;
                p_end = def.span;
                Some(def)
            } else {
                None
            };
            let p_span = p_start.merge(p_end);
            params.push(Param {
                name,
                ty,
                default_expr,
                span: p_span,
            });
            if matches!(self.peek_kind(), TokenKind::Comma) {
                self.advance();
            } else {
                break;
            }
        }
        self.consume(&TokenKind::RParen, "Expected `)` after parameters")?;
        Some(params)
    }

    fn parse_lambda_params(&mut self, open: &TokenKind, close: &TokenKind) -> Option<Vec<LambdaParam>> {
        self.consume(open, "Expected lambda parameter list start")?;
        let mut params = Vec::new();
        while std::mem::discriminant(self.peek_kind()) != std::mem::discriminant(close)
            && !matches!(self.peek_kind(), TokenKind::Eof)
        {
            let p_start = self.current_span();
            let (name, name_span) = self.expect_ident("lambda parameter")?;
            let mut p_end = name_span;
            let ty = if matches!(self.peek_kind(), TokenKind::Colon) {
                self.advance();
                let t = self.parse_type()?;
                p_end = t.span;
                Some(t)
            } else {
                None
            };
            let default_expr = if matches!(self.peek_kind(), TokenKind::Eq) {
                self.advance();
                let def = self.parse_expr(0)?;
                p_end = def.span;
                Some(def)
            } else {
                None
            };
            params.push(LambdaParam {
                name,
                ty,
                default_expr,
                span: p_start.merge(p_end),
            });
            if matches!(self.peek_kind(), TokenKind::Comma) {
                self.advance();
            } else {
                break;
            }
        }
        self.consume(close, "Expected lambda parameter list end")?;
        Some(params)
    }

    fn parse_struct(&mut self, is_public: bool, attributes: Vec<Attribute>) -> Option<StructDecl> {
        let start = self.advance().span; // `struct`
        let (name, _) = self.expect_ident("struct name")?;
        self.consume(&TokenKind::LBrace, "Expected `{` after struct name")?;
        self.skip_separators();
        let mut fields = Vec::new();
        while !matches!(self.peek_kind(), TokenKind::RBrace | TokenKind::Eof) {
            let (f_name, f_start) = self.expect_ident("struct field")?;
            self.consume(&TokenKind::Colon, "Expected `:` after struct field")?;
            let ty = self.parse_type()?;
            let f_span = f_start.merge(ty.span);
            fields.push(StructField {
                name: f_name,
                ty,
                span: f_span,
            });
            if matches!(self.peek_kind(), TokenKind::Comma) {
                self.advance();
            }
            self.skip_separators();
        }
        let end = self.consume(&TokenKind::RBrace, "Expected `}` closing struct")?.span;
        Some(StructDecl {
            attributes,
            is_public,
            name,
            fields,
            span: start.merge(end),
        })
    }

    fn parse_union(&mut self, is_public: bool, attributes: Vec<Attribute>) -> Option<UnionDecl> {
        let start = self.advance().span; // `union`
        let (name, _) = self.expect_ident("union name")?;
        self.consume(&TokenKind::LBrace, "Expected `{` after union name")?;
        self.skip_separators();
        let mut fields = Vec::new();
        while !matches!(self.peek_kind(), TokenKind::RBrace | TokenKind::Eof) {
            let (f_name, f_start) = self.expect_ident("union field")?;
            self.consume(&TokenKind::Colon, "Expected `:` after union field")?;
            let ty = self.parse_type()?;
            let f_span = f_start.merge(ty.span);
            fields.push(StructField {
                name: f_name,
                ty,
                span: f_span,
            });
            if matches!(self.peek_kind(), TokenKind::Comma) {
                self.advance();
            }
            self.skip_separators();
        }
        let end = self.consume(&TokenKind::RBrace, "Expected `}` closing union")?.span;
        Some(UnionDecl {
            attributes,
            is_public,
            name,
            fields,
            span: start.merge(end),
        })
    }

    fn parse_enum(&mut self, is_public: bool) -> Option<EnumDecl> {
        let start = self.advance().span; // `enum`
        let (name, _) = self.expect_ident("enum name")?;
        self.consume(&TokenKind::LBrace, "Expected `{` after enum name")?;
        self.skip_separators();
        let mut variants = Vec::new();
        while !matches!(self.peek_kind(), TokenKind::RBrace | TokenKind::Eof) {
            let (v_name, v_start) = self.expect_ident("enum variant")?;
            let (payload, v_end) = if matches!(self.peek_kind(), TokenKind::LParen) {
                self.advance();
                let ty = self.parse_type()?;
                let end_p = self.consume(&TokenKind::RParen, "Expected `)`")?.span;
                (Some(ty), end_p)
            } else {
                (None, v_start)
            };
            variants.push(EnumVariant {
                name: v_name,
                payload,
                span: v_start.merge(v_end),
            });
            if matches!(self.peek_kind(), TokenKind::Comma) {
                self.advance();
            }
            self.skip_separators();
        }
        let end = self.consume(&TokenKind::RBrace, "Expected `}` closing enum")?.span;
        Some(EnumDecl {
            is_public,
            name,
            variants,
            span: start.merge(end),
        })
    }

    fn parse_impl(&mut self) -> Option<ImplBlock> {
        let start = self.advance().span; // `impl`
        let (target_name, _) = self.expect_ident("impl target type")?;
        self.consume(&TokenKind::LBrace, "Expected `{` for impl block")?;
        self.skip_separators();
        let mut methods = Vec::new();
        while !matches!(self.peek_kind(), TokenKind::RBrace | TokenKind::Eof) {
            let attrs = self.parse_attributes();
            let is_pub = if matches!(self.peek_kind(), TokenKind::Public | TokenKind::Export) {
                self.advance();
                true
            } else {
                false
            };
            methods.push(self.parse_function(is_pub, attrs)?);
            self.skip_separators();
        }
        let end = self.consume(&TokenKind::RBrace, "Expected `}` closing impl")?.span;
        Some(ImplBlock {
            target_name,
            methods,
            span: start.merge(end),
        })
    }

    fn parse_type_alias(&mut self, is_public: bool) -> Option<TypeAliasDecl> {
        let start = self.advance().span; // `type`
        let (name, _) = self.expect_ident("type alias name")?;
        self.consume(&TokenKind::Eq, "Expected `=` in type alias")?;
        let target = self.parse_type()?;
        let span = start.merge(target.span);
        self.expect_stmt_end();
        Some(TypeAliasDecl {
            is_public,
            name,
            target,
            span,
        })
    }

    fn parse_const(&mut self, is_public: bool) -> Option<ConstDecl> {
        let start = self.advance().span; // `const`
        let (name, _) = self.expect_ident("constant name")?;
        self.consume(&TokenKind::Colon, "Expected `:` in constant declaration")?;
        let ty = self.parse_type()?;
        self.consume(&TokenKind::Eq, "Expected `=` in constant declaration")?;
        let value = self.parse_expr(0)?;
        let span = start.merge(value.span);
        self.expect_stmt_end();
        Some(ConstDecl {
            is_public,
            name,
            ty,
            value,
            span,
        })
    }

    fn parse_type(&mut self) -> Option<TypeExpr> {
        let start = self.current_span();
        match self.peek_kind().clone() {
            TokenKind::Void => {
                let s = self.advance().span;
                Some(TypeExpr {
                    kind: TypeKind::Void,
                    span: s,
                })
            }
            TokenKind::Star => {
                self.advance();
                let mutable = if matches!(self.peek_kind(), TokenKind::Mut) {
                    self.advance();
                    true
                } else {
                    false
                };
                let inner = self.parse_type()?;
                let span = start.merge(inner.span);
                Some(TypeExpr {
                    kind: TypeKind::Pointer {
                        mutable,
                        inner: Box::new(inner),
                    },
                    span,
                })
            }
            TokenKind::LBracket => {
                self.advance();
                if matches!(self.peek_kind(), TokenKind::RBracket) {
                    self.advance();
                    let inner = self.parse_type()?;
                    let span = start.merge(inner.span);
                    Some(TypeExpr {
                        kind: TypeKind::Slice {
                            inner: Box::new(inner),
                        },
                        span,
                    })
                } else if let TokenKind::IntLit(size) = *self.peek_kind() {
                    self.advance();
                    self.consume(&TokenKind::RBracket, "Expected `]` in array type")?;
                    let inner = self.parse_type()?;
                    let span = start.merge(inner.span);
                    Some(TypeExpr {
                        kind: TypeKind::Array {
                            size: size as usize,
                            inner: Box::new(inner),
                        },
                        span,
                    })
                } else {
                    self.diagnostics.push(Diagnostic::error(
                        "E0106",
                        "Expected array length or `]` in slice type",
                        self.current_span(),
                    ));
                    None
                }
            }
            TokenKind::Ident(name) => {
                let s = self.advance().span;
                Some(TypeExpr {
                    kind: TypeKind::Named(name),
                    span: s,
                })
            }
            _ => {
                let tok = self.peek().clone();
                self.diagnostics.push(Diagnostic::error(
                    "E0107",
                    format!("Expected type expression, found '{}'", tok.lexeme),
                    tok.span,
                ));
                None
            }
        }
    }

    fn parse_block(&mut self) -> Option<Block> {
        let start = self.consume(&TokenKind::LBrace, "Expected `{`")?.span;
        self.skip_separators();
        let mut stmts = Vec::new();
        while !matches!(self.peek_kind(), TokenKind::RBrace | TokenKind::Eof) {
            if let Some(s) = self.parse_stmt() {
                stmts.push(s);
            } else {
                self.synchronize();
            }
            self.skip_separators();
        }
        let end = self.consume(&TokenKind::RBrace, "Expected `}`")?.span;
        Some(Block {
            stmts,
            span: start.merge(end),
        })
    }

    fn parse_stmt(&mut self) -> Option<Stmt> {
        let start = self.current_span();
        match self.peek_kind() {
            TokenKind::Let | TokenKind::Var => {
                let mutable = matches!(self.advance().kind, TokenKind::Var);
                if !mutable && matches!(self.peek_kind(), TokenKind::LParen) {
                    self.advance();
                    let mut names = Vec::new();
                    while !matches!(self.peek_kind(), TokenKind::RParen | TokenKind::Eof) {
                        let (n, n_span) = self.expect_ident("variable name in tuple destructuring")?;
                        let mut end_sp = n_span;
                        let ty = if matches!(self.peek_kind(), TokenKind::Colon) {
                            self.advance();
                            let t = self.parse_type()?;
                            end_sp = t.span;
                            Some(t)
                        } else {
                            None
                        };
                        names.push((n, ty, n_span.merge(end_sp)));
                        if matches!(self.peek_kind(), TokenKind::Comma) {
                            self.advance();
                        } else {
                            break;
                        }
                    }
                    self.consume(&TokenKind::RParen, "Expected `)` in tuple destructuring")?;
                    self.consume(&TokenKind::Eq, "Expected `=` in tuple destructuring")?;
                    let init = self.parse_expr(0)?;
                    let span = start.merge(init.span);
                    self.expect_stmt_end();
                    return Some(Stmt {
                        kind: StmtKind::LetTuple { names, init },
                        span,
                    });
                }
                let (name, _) = self.expect_ident("variable name")?;
                let ty = if matches!(self.peek_kind(), TokenKind::Colon) {
                    self.advance();
                    Some(self.parse_type()?)
                } else {
                    None
                };
                self.consume(&TokenKind::Eq, "Expected `=` in variable declaration")?;
                let init = self.parse_expr(0)?;
                let span = start.merge(init.span);
                self.expect_stmt_end();
                Some(Stmt {
                    kind: StmtKind::Let {
                        mutable,
                        name,
                        ty,
                        init,
                    },
                    span,
                })
            }
            TokenKind::Return => {
                self.advance();
                let val = if matches!(
                    self.peek_kind(),
                    TokenKind::Newline | TokenKind::Semicolon | TokenKind::RBrace | TokenKind::Eof
                ) {
                    None
                } else {
                    Some(self.parse_expr(0)?)
                };
                let end = val.as_ref().map(|v| v.span).unwrap_or(start);
                self.expect_stmt_end();
                Some(Stmt {
                    kind: StmtKind::Return(val),
                    span: start.merge(end),
                })
            }
            TokenKind::If => self.parse_if_stmt(),
            TokenKind::While => {
                self.advance();
                let cond = self.parse_expr(0)?;
                let body = self.parse_block()?;
                let span = start.merge(body.span);
                Some(Stmt {
                    kind: StmtKind::While { cond, body },
                    span,
                })
            }
            TokenKind::For => {
                self.advance();
                let (first_var, _) = self.expect_ident("loop variable")?;
                let (index_name, var_name) = if matches!(self.peek_kind(), TokenKind::Comma) {
                    self.advance();
                    let (item_var, _) = self.expect_ident("loop item variable")?;
                    (Some(first_var), item_var)
                } else {
                    (None, first_var)
                };
                self.consume(&TokenKind::In, "Expected `in` in `for` loop")?;
                let iterable = self.parse_expr(0)?;
                let body = self.parse_block()?;
                let span = start.merge(body.span);
                Some(Stmt {
                    kind: StmtKind::For {
                        index_name,
                        var_name,
                        iterable,
                        body,
                    },
                    span,
                })
            }
            TokenKind::Loop => {
                self.advance();
                let body = self.parse_block()?;
                let span = start.merge(body.span);
                Some(Stmt {
                    kind: StmtKind::Loop { body },
                    span,
                })
            }
            TokenKind::Match => self.parse_match_stmt(),
            TokenKind::Defer => {
                self.advance();
                let inner = self.parse_stmt()?;
                let span = start.merge(inner.span);
                Some(Stmt {
                    kind: StmtKind::Defer(Box::new(inner)),
                    span,
                })
            }
            TokenKind::Unsafe => {
                self.advance();
                let block = self.parse_block()?;
                let span = start.merge(block.span);
                Some(Stmt {
                    kind: StmtKind::Unsafe(block),
                    span,
                })
            }
            TokenKind::Asm => {
                self.advance();
                let volatile = if matches!(self.peek_kind(), TokenKind::Volatile) {
                    self.advance();
                    true
                } else {
                    false
                };
                self.consume(&TokenKind::LBrace, "Expected `{` for inline assembly block")?;
                self.skip_separators();
                let mut instructions = Vec::new();
                while !matches!(self.peek_kind(), TokenKind::RBrace | TokenKind::Eof) {
                    if let TokenKind::StringLit(inst) = self.peek_kind().clone() {
                        self.advance();
                        instructions.push(inst);
                    } else {
                        let tok = self.peek().clone();
                        self.diagnostics.push(Diagnostic::error(
                            "E0110",
                            format!("Expected assembly instruction string literal, found '{}'", tok.lexeme),
                            tok.span,
                        ));
                        self.advance();
                    }
                    self.skip_separators();
                }
                let end = self.consume(&TokenKind::RBrace, "Expected `}` closing asm block")?.span;
                Some(Stmt {
                    kind: StmtKind::InlineAsm {
                        volatile,
                        instructions,
                    },
                    span: start.merge(end),
                })
            }
            TokenKind::Break => {
                self.advance();
                self.expect_stmt_end();
                Some(Stmt {
                    kind: StmtKind::Break,
                    span: start,
                })
            }
            TokenKind::Continue => {
                self.advance();
                self.expect_stmt_end();
                Some(Stmt {
                    kind: StmtKind::Continue,
                    span: start,
                })
            }
            _ => {
                let expr = self.parse_expr(0)?;
                let assign_op = match self.peek_kind() {
                    TokenKind::Eq => Some(AssignOp::Assign),
                    TokenKind::PlusEq => Some(AssignOp::AddAssign),
                    TokenKind::MinusEq => Some(AssignOp::SubAssign),
                    TokenKind::StarEq => Some(AssignOp::MulAssign),
                    TokenKind::SlashEq => Some(AssignOp::DivAssign),
                    TokenKind::PercentEq => Some(AssignOp::ModAssign),
                    TokenKind::AmpEq => Some(AssignOp::BitAndAssign),
                    TokenKind::PipeEq => Some(AssignOp::BitOrAssign),
                    TokenKind::CaretEq => Some(AssignOp::BitXorAssign),
                    TokenKind::ShlEq => Some(AssignOp::ShlAssign),
                    TokenKind::ShrEq => Some(AssignOp::ShrAssign),
                    _ => None,
                };
                if let Some(op) = assign_op {
                    self.advance();
                    let value = self.parse_expr(0)?;
                    let span = expr.span.merge(value.span);
                    self.expect_stmt_end();
                    Some(Stmt {
                        kind: StmtKind::Assign {
                            target: expr,
                            op,
                            value,
                        },
                        span,
                    })
                } else if matches!(expr.kind, ExprKind::Field { .. })
                    && matches!(
                        self.peek_kind(),
                        TokenKind::Ident(_)
                            | TokenKind::StringLit(_)
                            | TokenKind::IntLit(_)
                            | TokenKind::FloatLit(_)
                            | TokenKind::True
                            | TokenKind::False
                            | TokenKind::LParen
                            | TokenKind::LBracket
                    )
                {
                    let mut args = vec![self.parse_expr(0)?];
                    while matches!(self.peek_kind(), TokenKind::Comma) {
                        self.advance();
                        args.push(self.parse_expr(0)?);
                    }
                    let end_span = args.last().map(|a| a.span).unwrap_or(expr.span);
                    let span = expr.span.merge(end_span);
                    self.expect_stmt_end();
                    Some(Stmt {
                        kind: StmtKind::Expr(Expr {
                            kind: ExprKind::Call {
                                callee: Box::new(expr),
                                args,
                            },
                            span,
                        }),
                        span,
                    })
                } else {
                    let span = expr.span;
                    self.expect_stmt_end();
                    Some(Stmt {
                        kind: StmtKind::Expr(expr),
                        span,
                    })
                }
            }
        }
    }

    fn parse_if_stmt(&mut self) -> Option<Stmt> {
        let start = self.advance().span; // `if`
        let cond = self.parse_expr(0)?;
        let then_block = self.parse_block()?;
        let mut end = then_block.span;
        let else_block = if matches!(self.peek_kind(), TokenKind::Else) {
            self.advance();
            if matches!(self.peek_kind(), TokenKind::If) {
                let nested = self.parse_if_stmt()?;
                end = nested.span;
                Some(Block {
                    stmts: vec![nested],
                    span: end,
                })
            } else {
                let blk = self.parse_block()?;
                end = blk.span;
                Some(blk)
            }
        } else {
            None
        };
        Some(Stmt {
            kind: StmtKind::If {
                cond,
                then_block,
                else_block,
            },
            span: start.merge(end),
        })
    }

    fn parse_match_stmt(&mut self) -> Option<Stmt> {
        let start = self.advance().span; // `match`
        let scrutinee = self.parse_expr(0)?;
        self.consume(&TokenKind::LBrace, "Expected `{` after match expression")?;
        self.skip_separators();
        let mut arms = Vec::new();
        while !matches!(self.peek_kind(), TokenKind::RBrace | TokenKind::Eof) {
            let arm_start = self.current_span();
            let pattern = if matches!(self.peek_kind(), TokenKind::Case) {
                self.advance();
                Some(self.parse_expr(0)?)
            } else if matches!(self.peek_kind(), TokenKind::Default) {
                self.advance();
                None
            } else {
                self.diagnostics.push(Diagnostic::error(
                    "E0108",
                    "Expected `case` or `default` inside `match`",
                    arm_start,
                ));
                return None;
            };
            self.consume(&TokenKind::FatArrow, "Expected `=>` in match arm")?;
            let body = if matches!(self.peek_kind(), TokenKind::LBrace) {
                let blk = self.parse_block()?;
                let s = blk.span;
                Stmt {
                    kind: StmtKind::Block(blk),
                    span: s,
                }
            } else {
                self.parse_stmt()?
            };
            let arm_span = arm_start.merge(body.span);
            arms.push(MatchArm {
                pattern,
                body,
                span: arm_span,
            });
            self.skip_separators();
        }
        let end = self.consume(&TokenKind::RBrace, "Expected `}` closing match")?.span;
        Some(Stmt {
            kind: StmtKind::Match { scrutinee, arms },
            span: start.merge(end),
        })
    }

    fn parse_expr(&mut self, min_prec: u8) -> Option<Expr> {
        let mut left = self.parse_unary()?;

        loop {
            if matches!(self.peek_kind(), TokenKind::DotDot | TokenKind::DotDotEq) && min_prec <= 1 {
                let inclusive = matches!(self.advance().kind, TokenKind::DotDotEq);
                let right = self.parse_expr(2)?;
                let span = left.span.merge(right.span);
                left = Expr {
                    kind: ExprKind::Range {
                        start: Box::new(left),
                        end: Box::new(right),
                        inclusive,
                    },
                    span,
                };
                continue;
            }

            let Some((op, prec)) = self.peek_binary_op() else {
                break;
            };
            if prec < min_prec {
                break;
            }
            self.advance();
            let right = self.parse_expr(prec + 1)?;
            let span = left.span.merge(right.span);
            left = Expr {
                kind: ExprKind::Binary {
                    op,
                    left: Box::new(left),
                    right: Box::new(right),
                },
                span,
            };
        }

        Some(left)
    }

    fn peek_binary_op(&self) -> Option<(BinaryOp, u8)> {
        match self.peek_kind() {
            TokenKind::QuestionQuestion => Some((BinaryOp::NullCoalesce, 2)),
            TokenKind::Or | TokenKind::PipePipe => Some((BinaryOp::Or, 3)),
            TokenKind::And | TokenKind::AmpAmp => Some((BinaryOp::And, 4)),
            TokenKind::EqEq => Some((BinaryOp::Eq, 5)),
            TokenKind::BangEq => Some((BinaryOp::Ne, 5)),
            TokenKind::Lt => Some((BinaryOp::Lt, 5)),
            TokenKind::LtEq => Some((BinaryOp::Le, 5)),
            TokenKind::Gt => Some((BinaryOp::Gt, 5)),
            TokenKind::GtEq => Some((BinaryOp::Ge, 5)),
            TokenKind::Pipe => Some((BinaryOp::BitOr, 6)),
            TokenKind::Caret => Some((BinaryOp::BitXor, 7)),
            TokenKind::Amp => Some((BinaryOp::BitAnd, 8)),
            TokenKind::Shl => Some((BinaryOp::Shl, 9)),
            TokenKind::Shr => Some((BinaryOp::Shr, 9)),
            TokenKind::Plus => Some((BinaryOp::Add, 10)),
            TokenKind::Minus => Some((BinaryOp::Sub, 10)),
            TokenKind::Star => Some((BinaryOp::Mul, 11)),
            TokenKind::Slash => Some((BinaryOp::Div, 11)),
            TokenKind::Percent => Some((BinaryOp::Mod, 11)),
            _ => None,
        }
    }

    fn parse_unary(&mut self) -> Option<Expr> {
        let start = self.current_span();
        match self.peek_kind() {
            TokenKind::Minus => {
                self.advance();
                let operand = self.parse_unary()?;
                let span = start.merge(operand.span);
                Some(Expr {
                    kind: ExprKind::Unary {
                        op: UnaryOp::Neg,
                        operand: Box::new(operand),
                    },
                    span,
                })
            }
            TokenKind::Not | TokenKind::Bang => {
                self.advance();
                let operand = self.parse_unary()?;
                let span = start.merge(operand.span);
                Some(Expr {
                    kind: ExprKind::Unary {
                        op: UnaryOp::Not,
                        operand: Box::new(operand),
                    },
                    span,
                })
            }
            TokenKind::Tilde => {
                self.advance();
                let operand = self.parse_unary()?;
                let span = start.merge(operand.span);
                Some(Expr {
                    kind: ExprKind::Unary {
                        op: UnaryOp::BitNot,
                        operand: Box::new(operand),
                    },
                    span,
                })
            }
            TokenKind::Star => {
                self.advance();
                let operand = self.parse_unary()?;
                let span = start.merge(operand.span);
                Some(Expr {
                    kind: ExprKind::Unary {
                        op: UnaryOp::Deref,
                        operand: Box::new(operand),
                    },
                    span,
                })
            }
            TokenKind::Amp => {
                self.advance();
                let mutable = if matches!(self.peek_kind(), TokenKind::Mut) {
                    self.advance();
                    true
                } else {
                    false
                };
                let operand = self.parse_unary()?;
                let span = start.merge(operand.span);
                Some(Expr {
                    kind: ExprKind::Unary {
                        op: if mutable {
                            UnaryOp::AddrOfMut
                        } else {
                            UnaryOp::AddrOf
                        },
                        operand: Box::new(operand),
                    },
                    span,
                })
            }
            _ => self.parse_postfix(),
        }
    }

    fn parse_postfix(&mut self) -> Option<Expr> {
        let mut expr = self.parse_primary()?;

        loop {
            match self.peek_kind() {
                TokenKind::LParen => {
                    self.advance();
                    let mut args = Vec::new();
                    while !matches!(self.peek_kind(), TokenKind::RParen | TokenKind::Eof) {
                        args.push(self.parse_expr(0)?);
                        if matches!(self.peek_kind(), TokenKind::Comma) {
                            self.advance();
                        } else {
                            break;
                        }
                    }
                    let end = self.consume(&TokenKind::RParen, "Expected `)` after arguments")?.span;
                    let span = expr.span.merge(end);
                    expr = Expr {
                        kind: ExprKind::Call {
                            callee: Box::new(expr),
                            args,
                        },
                        span,
                    };
                }
                TokenKind::Dot => {
                    self.advance();
                    let (field, f_span) = if let TokenKind::IntLit(n) = self.peek_kind().clone() {
                        let s = self.advance().span;
                        (n.to_string(), s)
                    } else {
                        self.expect_member("field name")?
                    };
                    let span = expr.span.merge(f_span);
                    expr = Expr {
                        kind: ExprKind::Field {
                            object: Box::new(expr),
                            field,
                        },
                        span,
                    };
                }
                TokenKind::LBracket => {
                    self.advance();
                    let index = self.parse_expr(0)?;
                    let end = self.consume(&TokenKind::RBracket, "Expected `]`")?.span;
                    let span = expr.span.merge(end);
                    expr = Expr {
                        kind: ExprKind::Index {
                            object: Box::new(expr),
                            index: Box::new(index),
                        },
                        span,
                    };
                }
                _ => break,
            }
        }

        Some(expr)
    }

    fn parse_primary(&mut self) -> Option<Expr> {
        let tok = self.peek().clone();
        match tok.kind {
            TokenKind::IntLit(v) => {
                self.advance();
                Some(Expr {
                    kind: ExprKind::Int(v),
                    span: tok.span,
                })
            }
            TokenKind::FloatLit(v) => {
                self.advance();
                Some(Expr {
                    kind: ExprKind::Float(v),
                    span: tok.span,
                })
            }
            TokenKind::True => {
                self.advance();
                Some(Expr {
                    kind: ExprKind::Bool(true),
                    span: tok.span,
                })
            }
            TokenKind::False => {
                self.advance();
                Some(Expr {
                    kind: ExprKind::Bool(false),
                    span: tok.span,
                })
            }
            TokenKind::CharLit(c) => {
                self.advance();
                Some(Expr {
                    kind: ExprKind::Char(c),
                    span: tok.span,
                })
            }
            TokenKind::StringLit(s) => {
                self.advance();
                Some(Expr {
                    kind: ExprKind::Str(s),
                    span: tok.span,
                })
            }
            TokenKind::FString(raw_parts) => {
                self.advance();
                let mut parts = Vec::new();
                for rp in raw_parts {
                    match rp {
                        FStrTokenPart::Lit(s) => parts.push(FStrPart::Lit(s)),
                        FStrTokenPart::Expr(raw) => {
                            let toks = match Lexer::new(&raw).tokenize() {
                                Ok(t) => t,
                                Err(diags) => {
                                    self.diagnostics.extend(diags);
                                    return None;
                                }
                            };
                            let mut sub = Parser::new(toks);
                            let e = sub.parse_expr(0);
                            self.diagnostics.extend(sub.diagnostics);
                            parts.push(FStrPart::Expr(e?));
                        }
                    }
                }
                Some(Expr {
                    kind: ExprKind::FStr(parts),
                    span: tok.span,
                })
            }
            TokenKind::Null => {
                self.advance();
                Some(Expr {
                    kind: ExprKind::Null,
                    span: tok.span,
                })
            }
            TokenKind::SelfKw => {
                self.advance();
                Some(Expr {
                    kind: ExprKind::SelfExpr,
                    span: tok.span,
                })
            }
            TokenKind::Func => {
                self.advance();
                let params = self.parse_lambda_params(&TokenKind::LParen, &TokenKind::RParen)?;
                let return_type = if matches!(self.peek_kind(), TokenKind::Arrow) {
                    self.advance();
                    Some(self.parse_type()?)
                } else {
                    None
                };
                let block = self.parse_block()?;
                let end = block.span;
                Some(Expr {
                    kind: ExprKind::Lambda {
                        params,
                        return_type,
                        body: LambdaBody::Block(block),
                    },
                    span: tok.span.merge(end),
                })
            }
            TokenKind::PipePipe => {
                self.advance();
                let (body, end) = if matches!(self.peek_kind(), TokenKind::LBrace) {
                    let b = self.parse_block()?;
                    let s = b.span;
                    (LambdaBody::Block(b), s)
                } else {
                    let e = self.parse_expr(0)?;
                    let s = e.span;
                    (LambdaBody::Expr(Box::new(e)), s)
                };
                Some(Expr {
                    kind: ExprKind::Lambda {
                        params: Vec::new(),
                        return_type: None,
                        body,
                    },
                    span: tok.span.merge(end),
                })
            }
            TokenKind::Pipe => {
                let params = self.parse_lambda_params(&TokenKind::Pipe, &TokenKind::Pipe)?;
                let (body, end) = if matches!(self.peek_kind(), TokenKind::LBrace) {
                    let b = self.parse_block()?;
                    let s = b.span;
                    (LambdaBody::Block(b), s)
                } else {
                    let e = self.parse_expr(0)?;
                    let s = e.span;
                    (LambdaBody::Expr(Box::new(e)), s)
                };
                Some(Expr {
                    kind: ExprKind::Lambda {
                        params,
                        return_type: None,
                        body,
                    },
                    span: tok.span.merge(end),
                })
            }
            TokenKind::If => {
                let if_stmt = self.parse_if_stmt()?;
                let sp = if_stmt.span;
                if let StmtKind::If {
                    cond,
                    then_block,
                    else_block,
                } = if_stmt.kind
                {
                    Some(Expr {
                        kind: ExprKind::IfExpr {
                            cond: Box::new(cond),
                            then_block,
                            else_block,
                        },
                        span: sp,
                    })
                } else {
                    None
                }
            }
            TokenKind::Cast => {
                self.advance();
                self.consume(&TokenKind::Lt, "Expected `<` after `cast`")?;
                let target_ty = self.parse_type()?;
                self.consume(&TokenKind::Gt, "Expected `>` after cast type")?;
                self.consume(&TokenKind::LParen, "Expected `(` for cast expression")?;
                let inner = self.parse_expr(0)?;
                let end = self.consume(&TokenKind::RParen, "Expected `)`")?.span;
                Some(Expr {
                    kind: ExprKind::Cast {
                        target_ty,
                        expr: Box::new(inner),
                    },
                    span: tok.span.merge(end),
                })
            }
            TokenKind::Sizeof => {
                self.advance();
                self.consume(&TokenKind::LParen, "Expected `(` after `sizeof`")?;
                let ty = self.parse_type()?;
                let end = self.consume(&TokenKind::RParen, "Expected `)`")?.span;
                Some(Expr {
                    kind: ExprKind::SizeOf(ty),
                    span: tok.span.merge(end),
                })
            }
            TokenKind::Alignof => {
                self.advance();
                self.consume(&TokenKind::LParen, "Expected `(` after `alignof`")?;
                let ty = self.parse_type()?;
                let end = self.consume(&TokenKind::RParen, "Expected `)`")?.span;
                Some(Expr {
                    kind: ExprKind::AlignOf(ty),
                    span: tok.span.merge(end),
                })
            }
            TokenKind::Ident(name) => {
                self.advance();
                if matches!(self.peek_kind(), TokenKind::ColonColon) {
                    let mut segments = vec![name];
                    let mut end_span = tok.span;
                    while matches!(self.peek_kind(), TokenKind::ColonColon) {
                        self.advance();
                        let (seg, seg_span) = self.expect_member("path segment")?;
                        segments.push(seg);
                        end_span = seg_span;
                    }
                    return Some(Expr {
                        kind: ExprKind::Path(segments),
                        span: tok.span.merge(end_span),
                    });
                }
                // Disambiguate StructInit (`Point { x: 1, y: 2 }`) when `{` is followed by `ident :`
                if matches!(self.peek_kind(), TokenKind::LBrace)
                    && matches!(self.peek_next_kind(), TokenKind::Ident(_))
                {
                    let save = self.pos;
                    self.advance(); // `{`
                    if matches!(self.peek_next_kind(), TokenKind::Colon) {
                        self.skip_separators();
                        let mut fields = Vec::new();
                        while !matches!(self.peek_kind(), TokenKind::RBrace | TokenKind::Eof) {
                            let (f_name, _) = self.expect_ident("struct field name")?;
                            self.consume(&TokenKind::Colon, "Expected `:` in struct literal")?;
                            let val = self.parse_expr(0)?;
                            fields.push((f_name, val));
                            if matches!(self.peek_kind(), TokenKind::Comma) {
                                self.advance();
                            }
                            self.skip_separators();
                        }
                        let end = self.consume(&TokenKind::RBrace, "Expected `}`")?.span;
                        return Some(Expr {
                            kind: ExprKind::StructInit { name, fields },
                            span: tok.span.merge(end),
                        });
                    } else {
                        self.pos = save;
                    }
                }
                Some(Expr {
                    kind: ExprKind::Ident(name),
                    span: tok.span,
                })
            }
            TokenKind::LParen => {
                self.advance();
                if matches!(self.peek_kind(), TokenKind::RParen) {
                    let end = self.advance().span;
                    return Some(Expr {
                        kind: ExprKind::Tuple(Vec::new()),
                        span: tok.span.merge(end),
                    });
                }
                let first = self.parse_expr(0)?;
                if matches!(self.peek_kind(), TokenKind::Comma) {
                    let mut elems = vec![first];
                    while matches!(self.peek_kind(), TokenKind::Comma) {
                        self.advance();
                        if matches!(self.peek_kind(), TokenKind::RParen) {
                            break;
                        }
                        elems.push(self.parse_expr(0)?);
                    }
                    let end = self.consume(&TokenKind::RParen, "Expected `)`")?.span;
                    return Some(Expr {
                        kind: ExprKind::Tuple(elems),
                        span: tok.span.merge(end),
                    });
                }
                self.consume(&TokenKind::RParen, "Expected `)`")?;
                Some(first)
            }
            TokenKind::LBracket => {
                self.advance();
                if matches!(self.peek_kind(), TokenKind::RBracket) {
                    let end = self.advance().span;
                    return Some(Expr {
                        kind: ExprKind::ArrayInit(Vec::new()),
                        span: tok.span.merge(end),
                    });
                }
                let first = self.parse_expr(0)?;
                if matches!(self.peek_kind(), TokenKind::Semicolon) {
                    self.advance();
                    let count_tok = self.peek().clone();
                    let count = if let TokenKind::IntLit(n) = count_tok.kind {
                        self.advance();
                        n as usize
                    } else {
                        self.diagnostics.push(Diagnostic::error(
                            "E0111",
                            "Expected constant integer repeat count after `;` in array literal",
                            count_tok.span,
                        ));
                        return None;
                    };
                    let end = self.consume(&TokenKind::RBracket, "Expected `]`")?.span;
                    return Some(Expr {
                        kind: ExprKind::ArrayRepeat {
                            value: Box::new(first),
                            count,
                        },
                        span: tok.span.merge(end),
                    });
                }
                let mut elems = vec![first];
                while matches!(self.peek_kind(), TokenKind::Comma) {
                    self.advance();
                    if matches!(self.peek_kind(), TokenKind::RBracket) {
                        break;
                    }
                    elems.push(self.parse_expr(0)?);
                }
                let end = self.consume(&TokenKind::RBracket, "Expected `]`")?.span;
                Some(Expr {
                    kind: ExprKind::ArrayInit(elems),
                    span: tok.span.merge(end),
                })
            }
            _ => {
                self.diagnostics.push(Diagnostic::error(
                    "E0109",
                    format!("Unexpected token '{}' in expression", tok.lexeme),
                    tok.span,
                ));
                None
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lityx_lexer::Lexer;

    #[test]
    fn parses_core_example() {
        let src = r#"
package core.modules.test

import std.io

print("Hello, World!")
"#;
        let tokens = Lexer::new(src).tokenize().unwrap();
        let module = Parser::new(tokens).parse_module().unwrap();
        assert_eq!(module.package.path, vec!["core", "modules", "test"]);
        assert_eq!(module.imports.len(), 1);
        assert_eq!(module.imports[0].path, vec!["std", "io"]);
        assert_eq!(module.items.len(), 1);
    }

    #[test]
    fn parses_match_block_without_unsafe_and_paths_and_array_repeat() {
        let src = r#"
package test_mod
func main() -> i32 {
    let t = Instant::now()
    var buf: [4]u8 = [0; 4]
    var x: i32 = 1
    x |= 2
    let p = &mut x
    match x {
        case 3 => {
            x += 1
        }
        default => x = 0
    }
    return 0
}
"#;
        let tokens = Lexer::new(src).tokenize().unwrap();
        let module = Parser::new(tokens).parse_module().unwrap();
        if let TopLevelItem::Function(f) = &module.items[0] {
            assert!(matches!(f.body.stmts[5].kind, StmtKind::Match { .. }));
            if let StmtKind::Match { arms, .. } = &f.body.stmts[5].kind {
                assert!(matches!(arms[0].body.kind, StmtKind::Block(_)));
            }
        } else {
            panic!("expected function");
        }
    }
}

/**
 * Shapes of credentials that must never be published, also when a stranger's text holds one. None may try a run of
 * characters again from within it: a long one would take hours.
 */
const SECRETS: Readonly<Record<string, RegExp>> = {
	"GitHub token": /\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{60,}\b/,
	"AWS key": /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
	"private key": /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/,
	"Slack token": /\bxox[abeoprs]-[A-Za-z0-9-]{20,}/,
	"model provider key": /\bsk-(?:ant-|proj-|or-v1-)?[A-Za-z0-9_-]{32,}/,
	"Google key": /\bAIza[A-Za-z0-9_-]{35}\b/,
	"npm token": /\bnpm_[A-Za-z0-9]{36}\b/,
	"Stripe key": /\b[rs]k_live_[A-Za-z0-9]{20,}/,
	"Telegram token": /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/,
	"signed token": /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{18,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}/,
	"address with a password": /[a-z0-9+.-]:\/\/[^\s/:@"'<$]+:(?!\*+@|x{3,}@|pass(?:word)?@|secret@)[^\s/:@"'<$]{6,}@/i,
};

/** The kinds of credentials `text` holds; never their values. */
export const secretsIn = (text: string): string[] =>
	Object.entries(SECRETS).flatMap(([kind, shape]) => (shape.test(text) ? [kind] : []));

import { randomBytes } from 'crypto';

export function createCspNonce(): string {
	return randomBytes(18).toString('base64');
}

export function buildCsp(nonce: string): string {
	return `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;`;
}

function addNonceAttribute(openTag: string, nonce: string): string {
	if (/\snonce\s*=/i.test(openTag)) {
		return openTag.replace(/\snonce\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, ` nonce="${nonce}"`);
	}
	return openTag.replace(/^<script/i, `<script nonce="${nonce}"`);
}

/**
 * Adds the CSP nonce to real script elements only. A naive global replace would corrupt JS
 * literals such as React DOM's `` `<script>` `` string; the scanner copies script bodies verbatim
 * and only examines markup between closing and opening tags, matching HTML parsing.
 */
export function addScriptNonces(html: string, nonce: string): string {
	const lower = html.toLowerCase();
	let result = '';
	let cursor = 0;
	while (cursor < html.length) {
		let start = lower.indexOf('<script', cursor);
		while (start !== -1) {
			const after = lower[start + 7];
			if (after === undefined || /[\s/>]/.test(after)) {
				break;
			}
			start = lower.indexOf('<script', start + 7);
		}
		if (start === -1) {
			result += html.slice(cursor);
			break;
		}
		const tagEnd = html.indexOf('>', start + 7);
		if (tagEnd === -1) {
			result += html.slice(cursor);
			break;
		}
		result += html.slice(cursor, start) + addNonceAttribute(html.slice(start, tagEnd + 1), nonce);
		const closeStart = lower.indexOf('</script', tagEnd + 1);
		if (closeStart === -1) {
			result += html.slice(tagEnd + 1);
			break;
		}
		const closeEnd = html.indexOf('>', closeStart + 8);
		if (closeEnd === -1) {
			result += html.slice(tagEnd + 1);
			break;
		}
		result += html.slice(tagEnd + 1, closeEnd + 1);
		cursor = closeEnd + 1;
	}
	return result;
}

export function injectCspMeta(html: string, nonce: string): string {
	const meta = `<meta http-equiv="Content-Security-Policy" content="${buildCsp(nonce)}">`;
	const headMatch = /<head\b[^>]*>/i.exec(html);
	if (!headMatch) {
		return `${meta}\n${html}`;
	}
	const insertAt = headMatch.index + headMatch[0].length;
	return `${html.slice(0, insertAt)}\n    ${meta}${html.slice(insertAt)}`;
}

/** Prepares the single-file panel build for a VS Code Webview: CSP meta plus nonce on inline scripts. */
export function buildWebviewHtml(rawHtml: string, nonce: string): string {
	return injectCspMeta(addScriptNonces(rawHtml, nonce), nonce);
}

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

export function buildMissingPanelHtml(panelFile: string): string {
	const escapedPath = escapeHtml(panelFile);
	return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">`
		+ `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">`
		+ `<title>改动清单</title></head>`
		+ `<body style="margin:0;padding:24px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;line-height:1.6;">`
		+ `<h1 style="font-size:16px;margin:0 0 8px;">改动清单面板尚未构建</h1>`
		+ `<p style="margin:0 0 8px;">未找到面板文件 <code>dist/panel.html</code>（期望路径：<code>${escapedPath}</code>）。</p>`
		+ `<p style="margin:0;">请在 <code>git-cl-vscode</code> 目录执行 <code>npm run build:panel</code>，然后重新加载窗口。</p>`
		+ `</body></html>`;
}

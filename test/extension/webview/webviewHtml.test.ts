import { describe, expect, it } from 'vitest';
import {
	addScriptNonces,
	buildCsp,
	buildMissingPanelHtml,
	buildWebviewHtml,
	createCspNonce,
	injectCspMeta,
} from '../../../src/extension/webview/webviewHtml';

const NONCE = 'abc123+/=';

describe('webview CSP and nonce injection', () => {
	it('builds the approved CSP including font-src data:', () => {
		expect(buildCsp(NONCE)).toBe(
			`default-src 'none'; script-src 'nonce-${NONCE}'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;`
		);
	});

	it('injects the CSP meta at the start of head', () => {
		const html = '<!doctype html><html><head><title>x</title></head><body></body></html>';
		const result = injectCspMeta(html, NONCE);
		expect(result).toContain(
			`<head>\n    <meta http-equiv="Content-Security-Policy" content="${buildCsp(NONCE)}">`
		);
		expect(result.indexOf('Content-Security-Policy')).toBeLessThan(result.indexOf('<title>'));
	});

	it('adds nonce only to real script elements, leaving script strings untouched', () => {
		const html = '<html><head><script type="module" crossorigin>const a = `x <script> y`; '
			+ 'const b = "<\\/script>";</script></head><body><script>boot()</script></body></html>';
		const result = addScriptNonces(html, NONCE);
		expect(result).toContain(`<script nonce="${NONCE}" type="module" crossorigin>const a = \`x <script> y\`;`);
		expect(result).toContain(`<script nonce="${NONCE}">boot()</script>`);
		expect(result.match(/<script nonce=/g)).toHaveLength(2);
		expect(result).toContain('const b = "<\\/script>";');
	});

	it('ignores tags that merely start with the script prefix', () => {
		const html = '<html><body><scripts>not a tag</scripts><script>x()</script></body></html>';
		const result = addScriptNonces(html, NONCE);
		expect(result).toContain('<scripts>not a tag</scripts>');
		expect(result).toContain(`<script nonce="${NONCE}">x()</script>`);
	});

	it('replaces an existing nonce attribute instead of duplicating it', () => {
		const result = addScriptNonces('<html><head><script nonce="old" type="module">x()</script></head></html>', NONCE);
		expect(result).toContain(`<script nonce="${NONCE}" type="module">x()</script>`);
		expect(result.match(/nonce=/g)).toHaveLength(1);
	});

	it('prepares the bundled HTML with both the CSP meta and script nonces', () => {
		const html = '<!doctype html><html><head><title>改动清单</title></head>'
			+ '<body><div id="root"></div><script type="module">render(`<script>`)</script></body></html>';
		const result = buildWebviewHtml(html, NONCE);
		expect(result).toContain(buildCsp(NONCE));
		expect(result).toContain(`<script nonce="${NONCE}" type="module">render(\`<script>\`)</script>`);
	});

	it('renders a clear Chinese fallback page with the escaped expected path', () => {
		const html = buildMissingPanelHtml('/tmp/a&b/<repo>/dist/panel.html');
		expect(html).toContain('改动清单面板尚未构建');
		expect(html).toContain('npm run build:panel');
		expect(html).toContain('/tmp/a&amp;b/&lt;repo&gt;/dist/panel.html');
		expect(html).not.toContain('<repo>');
	});

	it('generates a non-empty random nonce', () => {
		expect(createCspNonce().length).toBeGreaterThan(10);
		expect(createCspNonce()).not.toBe(createCspNonce());
	});
});

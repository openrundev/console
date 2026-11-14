// SPDX-License-Identifier: Apache-2.0
// <builder-files> - read-only workspace file explorer + viewer for the
// builder session page.
//
//   <builder-files endpoint="/console/builder/file?id=X">
//     <nav class="bf-tree">…server-rendered file rows with [data-bf-file]…</nav>
//     <div class="bf-viewer">
//       <div class="bf-name"></div>
//       <div class="bf-body"><div class="bf-gutter"></div><pre class="bf-code"><code></code></pre></div>
//     </div>
//   </builder-files>
//
// Clicking a file row fetches the raw content from the endpoint and renders
// it with highlight.js (vendored, static/vendor/highlight.min.js) plus a
// line-number gutter. The highlight theme is defined here on top of the
// daisyUI theme variables, so it follows the light/dark theme automatically.
// Light DOM only, same rule as the other console components.

(function () {
	'use strict';

	function injectStyle() {
		if (document.getElementById('builder-files-style')) return;
		const css =
			'builder-files{display:flex}' +
			// file tree: native CSS resize, browser-rendered corner grip
			'builder-files .bf-tree{width:13rem;min-width:7rem;max-width:22rem;' +
			'resize:horizontal;overflow:auto;border-inline-end:1px solid var(--color-base-300)}' +
			// mobile (<48rem): the tree collapses into an expandable overlay
			// sidebar, closed by default; a narrow rail with a chevron stays
			// visible on the left to toggle it (rail injected in init). The
			// overlay is absolute INSIDE the component, so it never escapes
			// the card or fights sibling stacking contexts.
			'builder-files .bf-tree-toggle{display:none}' +
			'@media (max-width:47.9375rem){' +
			'builder-files{position:relative}' +
			'builder-files .bf-tree-toggle{display:flex;flex:none;width:1.75rem;align-items:center;' +
			'justify-content:center;padding:0;border:0;cursor:pointer;' +
			'border-inline-end:1px solid var(--color-base-300);' +
			'background:color-mix(in oklab,var(--color-base-200) 60%,var(--color-base-100));' +
			'color:color-mix(in oklab,var(--color-base-content) 70%,transparent)}' +
			'builder-files .bf-tree-toggle svg{width:1rem;height:1rem;transition:transform .15s}' +
			'builder-files.bf-tree-open .bf-tree-toggle svg{transform:rotate(180deg)}' +
			'builder-files .bf-tree{display:none;position:absolute;left:1.75rem;top:0;bottom:0;z-index:10;' +
			'width:min(15rem,calc(100% - 1.75rem));min-width:0;max-width:none;resize:none;' +
			'background:var(--color-base-100);' +
			'box-shadow:6px 0 16px -6px color-mix(in oklab,var(--color-base-content) 35%,transparent)}' +
			'builder-files.bf-tree-open .bf-tree{display:block}' +
			'}' +
			// tab panels: the hidden attribute must win over utility display classes
			'[data-bf-panel][hidden]{display:none!important}' +
			// resizable agent/preview split (xl+): the chat pane width comes
			// from a root-level variable so it survives HTMX partial swaps
			'@media (min-width:1280px){' +
			'.builder-split{display:flex;gap:0}' +
			'.builder-split>.bs-chat{width:var(--builder-split,40%);flex:none;min-width:300px;max-width:72%}' +
			'.builder-split>.bs-divider{display:flex;align-items:center;justify-content:center;' +
			'width:16px;flex:none;cursor:col-resize;touch-action:none}' +
			'.builder-split>.bs-preview{flex:1;min-width:0}' +
			'}' +
			'.bs-divider::before{content:"";width:4px;height:44px;border-radius:9999px;' +
			'background:color-mix(in oklab,var(--color-base-content) 22%,transparent);transition:background .15s}' +
			'.bs-divider:hover::before,.bs-divider:focus-visible::before,.bs-divider.bs-active::before{' +
			'background:var(--color-primary)}' +
			// the iframe would swallow pointermove events mid-drag
			'.builder-split.bs-dragging iframe{pointer-events:none}' +
			// layout: shared scroll container, gutter sticky left
			'.bf-body{display:flex;overflow:auto;font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);' +
			'font-size:12px;line-height:1.6}' +
			// 62% base-content mix: the 35% it launched with failed WCAG AA
			// contrast on the gutter background (caught by the axe suite when
			// the explorer joined the audited detail Files tab)
			'.bf-gutter{position:sticky;left:0;flex:none;padding:8px 10px 8px 14px;text-align:right;user-select:none;' +
			'color:color-mix(in oklab,var(--color-base-content) 62%,transparent);' +
			'background:color-mix(in oklab,var(--color-base-200) 80%,var(--color-base-100));' +
			'border-right:1px solid var(--color-base-300);white-space:pre}' +
			'.bf-code{flex:1;margin:0;padding:8px 14px;white-space:pre;tab-size:4}' +
			'.bf-code code{background:transparent;padding:0}' +
			// highlight theme on the daisyui variables: readable in both themes
			'.bf-code .hljs-comment,.bf-code .hljs-quote{color:color-mix(in oklab,var(--color-base-content) 62%,transparent)}' +
			// keywords route through the console's contrast-safe accent text
			// token (brand green as text fails AA; --or-accent-text is the
			// per-theme readable variant from accessibility.css)
			'.bf-code .hljs-keyword,.bf-code .hljs-selector-tag,.bf-code .hljs-meta{color:var(--or-accent-text,var(--color-secondary));font-weight:500}' +
			'.bf-code .hljs-string,.bf-code .hljs-regexp,.bf-code .hljs-addition{color:var(--color-success)}' +
			'.bf-code .hljs-number,.bf-code .hljs-literal,.bf-code .hljs-symbol{color:var(--or-code-num,var(--color-accent))}' +
			'.bf-code .hljs-title,.bf-code .hljs-name,.bf-code .hljs-section{color:var(--or-accent-text,var(--color-primary))}' +
			'.bf-code .hljs-attr,.bf-code .hljs-attribute,.bf-code .hljs-variable,.bf-code .hljs-template-variable{color:var(--color-info)}' +
			'.bf-code .hljs-built_in,.bf-code .hljs-type,.bf-code .hljs-class{color:var(--color-warning)}' +
			'.bf-code .hljs-deletion{color:var(--color-error)}' +
			'.bf-code .hljs-emphasis{font-style:italic}.bf-code .hljs-strong{font-weight:500}' +
			// active file row
			'[data-bf-file].bf-active{background:color-mix(in oklab,var(--color-primary) 12%,transparent);' +
			'color:var(--or-accent-text,var(--color-primary))}';
		const style = document.createElement('style');
		style.id = 'builder-files-style';
		style.textContent = css;
		document.head.appendChild(style);
	}

	// Language by file extension; only languages in the vendored common
	// build. Unknown extensions render as plain text
	const LANGUAGES = {
		py: 'python', star: 'python', js: 'javascript', mjs: 'javascript', ts: 'typescript',
		html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', css: 'css', scss: 'scss',
		json: 'json', md: 'markdown', sh: 'bash', bash: 'bash', sql: 'sql',
		go: 'go', java: 'java', rb: 'ruby', rs: 'rust', c: 'c', h: 'c', cpp: 'cpp',
		yaml: 'yaml', yml: 'yaml', toml: 'ini', ini: 'ini', txt: 'plaintext',
	};

	function languageFor(path) {
		const name = path.split('/').pop();
		if (name === 'Dockerfile') return 'bash';
		const ext = name.indexOf('.') >= 0 ? name.split('.').pop().toLowerCase() : '';
		// app.go.html and friends are Go templates; xml is the closest fit
		if (name.endsWith('.go.html')) return 'xml';
		return LANGUAGES[ext] || 'plaintext';
	}

	class BuilderFiles extends HTMLElement {
		connectedCallback() {
			if (document.readyState === 'loading') {
				document.addEventListener('DOMContentLoaded', () => this.init(), { once: true });
			} else {
				setTimeout(() => this.init(), 0);
			}
		}

		disconnectedCallback() {
			this.fileAbort?.abort();
			if (this.fitAbort) {
				this.fitAbort.abort();
			}
		}

		init() {
			if (!this.isConnected || this.initialized) return;
			this.initialized = true;
			injectStyle();

			// fill: stretch to the bottom of the viewport (the detail Files
			// tab). Re-measured on resize; the listener dies with the element
			if (this.hasAttribute('fill')) {
				this.fitAbort = new AbortController();
				const fit = () => {
					const top = this.getBoundingClientRect().top;
					this.style.height = Math.max(window.innerHeight - Math.max(top, 0) - 24, 280) + 'px';
				};
				fit();
				window.addEventListener('resize', fit, { signal: this.fitAbort.signal });
			}
			this.nameEl = this.querySelector('.bf-name');
			this.gutter = this.querySelector('.bf-gutter');
			this.code = this.querySelector('.bf-code code');

			// Mobile toggle rail for the collapsed tree (hidden >=48rem, see
			// the injected media query)
			if (!this.querySelector('.bf-tree-toggle')) {
				const toggle = document.createElement('button');
				toggle.type = 'button';
				toggle.className = 'bf-tree-toggle';
				toggle.setAttribute('aria-label', 'Toggle file list');
				toggle.setAttribute('aria-expanded', 'false');
				toggle.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" ' +
					'stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
					'stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>';
				this.insertBefore(toggle, this.firstChild);
			}

			this.addEventListener('click', (e) => {
				if (e.target.closest('.bf-tree-toggle')) {
					this.setTreeOpen(!this.classList.contains('bf-tree-open'));
					return;
				}
				const row = e.target.closest('[data-bf-file]');
				if (row) {
					e.preventDefault();
					this.open(row);
					// picking a file closes the mobile overlay (no-op on desktop,
					// where the class has no styling)
					this.setTreeOpen(false);
					return;
				}
				// a tap outside the open overlay closes it
				if (this.classList.contains('bf-tree-open') && !e.target.closest('.bf-tree')) {
					this.setTreeOpen(false);
				}
			});

			// urlparam: keep the selected file in the URL query string (the
			// detail Files tab passes urlparam="file") so reloads and shared
			// links restore it. Selection is replaceState, not pushState - a
			// history entry per file click would make Back tedious
			this.urlParam = this.getAttribute('urlparam');
			const wanted = this.urlParam
				? new URLSearchParams(window.location.search).get(this.urlParam)
				: null;

			// Open the file named in the URL when present, else the first
			// file (app.star when present) so the tab is never empty
			const rows = this.querySelectorAll('[data-bf-file]');
			let first = null;
			let fromUrl = null;
			rows.forEach((row) => {
				if (!first) first = row;
				if (row.getAttribute('data-bf-file') === 'app.star') first = row;
				if (wanted && row.getAttribute('data-bf-file') === wanted) fromUrl = row;
			});
			if (fromUrl || first) this.open(fromUrl || first);
		}

		setTreeOpen(open) {
			this.classList.toggle('bf-tree-open', open);
			const toggle = this.querySelector('.bf-tree-toggle');
			if (toggle) toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
		}

		async open(row) {
			// A slow response must never replace the newly selected file.
			this.fileAbort?.abort();
			const request = new AbortController();
			this.fileAbort = request;
			const path = row.getAttribute('data-bf-file');
			this.querySelectorAll('[data-bf-file].bf-active').forEach((el) => el.classList.remove('bf-active'));
			row.classList.add('bf-active');
			if (this.nameEl) this.nameEl.textContent = path;
			if (this.urlParam) {
				const url = new URL(window.location.href);
				url.searchParams.set(this.urlParam, path);
				history.replaceState(history.state, '', url);
			}
			this.renderText('Loading…', 'plaintext');
			try {
				const url = new URL(this.getAttribute('endpoint'), window.location.href);
				url.searchParams.set('path', path);
				const resp = await fetch(url, { signal: request.signal });
				const text = await resp.text();
				if (request.signal.aborted) return;
				if (!resp.ok || text.startsWith('error: ')) {
					this.renderText(text || 'error loading file', 'plaintext');
					return;
				}
				this.renderText(text, languageFor(path));
			} catch (e) {
				if (request.signal.aborted) return;
				this.renderText('error loading file: ' + e, 'plaintext');
			}
		}

		renderText(text, language) {
			if (!this.code) return;
			const lineCount = text === '' ? 1 : text.split('\n').length;
			let numbers = '';
			for (let i = 1; i <= lineCount; i++) numbers += i + '\n';
			if (this.gutter) this.gutter.textContent = numbers;
			if (window.hljs && language !== 'plaintext') {
				try {
					this.code.innerHTML = window.hljs.highlight(text, { language: language, ignoreIllegals: true }).value;
					return;
				} catch (e) { /* fall through to plain text */ }
			}
			this.code.textContent = text;
		}
	}

	customElements.define('builder-files', BuilderFiles);

	/* ---------- agent/preview pane resizing ---------- */
	// The split lives in a root-level CSS variable (survives HTMX swaps of
	// the session content) and persists across visits in localStorage

	const SPLIT_KEY = 'builder-split';
	try {
		const stored = parseFloat(localStorage.getItem(SPLIT_KEY));
		if (Number.isFinite(stored)) setSplit(stored, false);
	} catch (e) { /* storage may be unavailable */ }

	function setSplit(pct, persist) {
		const clamped = Math.max(25, Math.min(72, pct));
		const value = clamped.toFixed(1) + '%';
		document.documentElement.style.setProperty('--builder-split', value);
		syncSplitter(clamped);
		if (persist) {
			try { localStorage.setItem(SPLIT_KEY, value); } catch (e) { /* private mode */ }
		}
		return clamped;
	}

	// The divider is a focusable separator: it must expose its position
	// (aria-valuenow, the agent pane's share in percent) to assistive tech
	function syncSplitter(pct) {
		document.querySelectorAll('[data-bc-splitter]').forEach((divider) => {
			divider.setAttribute('aria-valuenow', String(Math.round(pct)));
		});
	}

	// The divider is rendered after this script runs and again by every
	// swap of the session content
	document.addEventListener('DOMContentLoaded', () => syncSplitter(currentSplit()));
	document.addEventListener('htmx:after:swap', () => syncSplitter(currentSplit()));

	function currentSplit() {
		const raw = getComputedStyle(document.documentElement).getPropertyValue('--builder-split');
		const parsed = parseFloat(raw);
		return isNaN(parsed) ? 40 : parsed;
	}

	document.addEventListener('pointerdown', (e) => {
		const divider = e.target.closest('[data-bc-splitter]');
		if (!divider) return;
		const container = divider.closest('.builder-split');
		if (!container) return;
		e.preventDefault();
		divider.setPointerCapture(e.pointerId);
		container.classList.add('bs-dragging');
		divider.classList.add('bs-active');
		const rect = container.getBoundingClientRect();
		const onMove = (ev) => {
			setSplit(((ev.clientX - rect.left) / rect.width) * 100, false);
		};
		const onUp = () => {
			divider.removeEventListener('pointermove', onMove);
			container.classList.remove('bs-dragging');
			divider.classList.remove('bs-active');
			setSplit(currentSplit(), true);
		};
		divider.addEventListener('pointermove', onMove);
		divider.addEventListener('pointerup', onUp, { once: true });
		divider.addEventListener('pointercancel', onUp, { once: true });
	});

	document.addEventListener('keydown', (e) => {
		if (!e.target.closest || !e.target.closest('[data-bc-splitter]')) return;
		if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
		e.preventDefault();
		setSplit(currentSplit() + (e.key === 'ArrowLeft' ? -2 : 2), true);
	});

	// Preview / Files tab switching on the session page. Document-level
	// delegation so HTMX partial re-renders keep working
	document.addEventListener('click', (e) => {
		const tab = e.target.closest('[data-bf-tab]');
		if (!tab) return;
		const root = tab.closest('[data-bf-tabs]');
		if (!root) return;
		const target = tab.getAttribute('data-bf-tab');
		root.querySelectorAll('[data-bf-tab]').forEach((btn) => {
			const active = btn === tab;
			btn.classList.toggle('tab-active', active);
			btn.setAttribute('aria-selected', active ? 'true' : 'false');
		});
		root.querySelectorAll('[data-bf-panel]').forEach((panel) => {
			panel.hidden = panel.getAttribute('data-bf-panel') !== target;
		});
	});
})();

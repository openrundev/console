// SPDX-License-Identifier: Apache-2.0
// <builder-chat> - live chat pane for the app builder session workspace.
//
//   <builder-chat stream="/console/builder/events?id=X" session="X">
//     <div class="bc-transcript">…server-rendered transcript…</div>
//     <div class="bc-status"></div>
//   </builder-chat>
//
// Connects to the stream URL (plain-text response of JSON lines, one builder
// event per line) and appends to the server-rendered transcript: agent
// message chunks stream into one bubble, tool calls render as chips, and
// turn completion refreshes the preview iframe. Light DOM only (DaisyUI +
// HTMX compatibility, same rule as the other console components).
//
// The composer form (data-builder-composer) posts through HTMX with
// hx-swap="none"; this element appends the user's bubble optimistically on
// htmx:after:request and clears the textarea. Failed connections are retried
// twice; opening a stream resets the failure count. An inline error line
// stops reconnects, and the page's HTMX refresh reflects the sandbox state.

(function () {
	'use strict';

	/* ---------- injected styles: message animations, typing indicator ---------- */

	// The unsent composer text, saved when a swap of #session-content
	// removes the element and the composer, restored by the new element's
	// init
	let pendingDraft = null;

	function injectStyle() {
		if (document.getElementById('builder-chat-style')) return;
		const css =
			// compact chat: tighter bubbles, line height and row rhythm than
			// the daisyUI chat defaults (dense transcripts read better)
			'builder-chat .chat{padding-top:1px;padding-bottom:1px}' +
			// transcript text carries unbreakable tokens (workspace paths,
			// urls) in bubbles AND chips; pre-wrap alone lets them poke out
			// of the bubble. overflow-wrap inherits to all rows
			'builder-chat .bc-transcript{overflow-wrap:anywhere}' +
			'builder-chat .chat-bubble{padding:0.3rem 0.6rem;font-size:0.8125rem;line-height:1.4;min-height:0}' +
			// agent replies are multi-paragraph: tighter leading than the
			// short user messages, and paragraph gaps at reduced height
			'builder-chat .chat-bubble.bc-md{line-height:1.3}' +
			'builder-chat .chat-bubble pre{margin:0.25rem 0;line-height:1.45}' +
			'builder-chat .chat-bubble strong.block{margin-top:0.25rem}' +
			'@keyframes bcIn{from{opacity:0;transform:translateY(8px) scale(.98)}to{opacity:1;transform:none}}' +
			'@keyframes bcDot{0%,60%,100%{transform:translateY(0);opacity:.35}30%{transform:translateY(-4px);opacity:1}}' +
			'.bc-anim{animation:bcIn .25s ease-out both}' +
			'.bc-typing{display:inline-flex;align-items:center;gap:4px;padding:2px 4px}' +
			'.bc-typing span{width:6px;height:6px;border-radius:9999px;background:currentColor;opacity:.4;' +
			'animation:bcDot 1.2s infinite ease-in-out}' +
			'.bc-typing span:nth-child(2){animation-delay:.15s}' +
			'.bc-typing span:nth-child(3){animation-delay:.3s}' +
			'@keyframes bcPop{0%{transform:scale(1)}50%{transform:scale(1.35)}100%{transform:scale(1)}}' +
			'.bc-pop{animation:bcPop .25s ease-out}' +
			'@media (prefers-reduced-motion: reduce){.bc-anim{animation:none}.bc-typing span{animation:none;opacity:.6}' +
			'.bc-pop{animation:none}}';
		const style = document.createElement('style');
		style.id = 'builder-chat-style';
		style.textContent = css;
		document.head.appendChild(style);
	}

	/* ---------- minimal markdown rendering ---------- */
	// Safe subset for agent replies: all input is HTML-escaped first, then
	// fenced code blocks, inline code, bold, http(s) links, headings and
	// bullets are converted. Everything else stays literal text (the bubble
	// is whitespace-pre-wrap, so newlines render as-is)

	function esc(s) {
		// Quotes must be escaped too: inlineMd interpolates escaped text into
		// the link href attribute, where a raw " would break out of the value
		return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
	}

	function inlineMd(s) {
		// s is already escaped
		s = s.replace(/`([^`]+)`/g, '<code class="bg-base-300/60 px-1 rounded text-xs">$1</code>');
		s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
		s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
			'<a class="link" target="_blank" rel="noopener" href="$2">$1</a>');
		return s;
	}

	function mdRender(raw) {
		const parts = raw.split('```');
		let out = '';
		for (let i = 0; i < parts.length; i++) {
			if (i % 2 === 1) {
				// fenced code block; drop the language tag line
				let code = parts[i];
				const nl = code.indexOf('\n');
				if (nl >= 0) code = code.slice(nl + 1);
				else code = '';
				out += '<pre class="bg-base-300/40 rounded-box p-2 overflow-x-auto text-xs my-1"><code>' +
					esc(code.replace(/\n$/, '')) + '</code></pre>';
			} else {
				const lines = parts[i].split('\n');
				const rendered = [];
				for (let j = 0; j < lines.length; j++) {
					const line = lines[j];
					const heading = line.match(/^#{1,4}\s+(.*)$/);
					if (heading) {
						rendered.push('<strong class="block mt-1">' + inlineMd(esc(heading[1])) + '</strong>');
						continue;
					}
					const bullet = line.match(/^\s*[-*]\s+(.*)$/);
					if (bullet) {
						rendered.push('<span class="block pl-3">• ' + inlineMd(esc(bullet[1])) + '</span>');
						continue;
					}
					rendered.push(inlineMd(esc(line)));
				}
				out += rendered.join('\n');
			}
		}
		return out;
	}

	class BuilderChat extends HTMLElement {
		connectedCallback() {
			// During initial HTML parsing connectedCallback fires before the
			// element's children exist; defer init until they are parsed.
			// (HTMX swaps insert complete subtrees, where readyState is
			// already interactive/complete and the timeout path is enough)
			if (document.readyState === 'loading') {
				document.addEventListener('DOMContentLoaded', () => this.init(), { once: true });
			} else {
				setTimeout(() => this.init(), 0);
			}
		}

		init() {
			if (!this.isConnected || this.initialized) return;
			this.initialized = true;
			injectStyle();
			this.transcript = this.querySelector('.bc-transcript');
			this.statusEl = this.querySelector('.bc-status');
			this.streaming = this.querySelector('[data-bc-streaming] .chat-bubble');
			this.streamRaw = this.streaming ? this.streaming.textContent : '';
			this.pendingBreak = false;
			this.aborter = null;
			this.failures = 0;
			this.toolChips = {}; // tool call id -> chip entry, for status updates
			this.turnActive = this.hasAttribute('turn-active');
			if (this.turnActive) this.setStatus('The agent is working…');

			// Render markdown in the server-rendered agent bubbles (they are
			// plain escaped text from the template)
			this.querySelectorAll('.bc-md').forEach((bubble) => {
				bubble.innerHTML = mdRender(bubble.textContent);
			});

			// Optimistic user bubble + textarea clear on send
			const page = this.closest('main') || document;
			this.composer = page.querySelector('[data-builder-composer]');
			// Remember a server-disabled send button (missing permission /
			// stopped sandbox) so turn toggling never re-enables it
			const sendBtn = this.composer && this.composer.querySelector('button[type=submit]');
			this.sendLocked = !!(sendBtn && sendBtn.disabled);
			if (this.turnActive) this.setTurnActive(true);
			this.onAfterRequest = (e) => {
				// htmx 4 request context: the response headers HX-Retarget /
				// HX-Reswap (ctx.hx) override the element's own target and
				// hx-swap=none, so a retargeted error block is swapped into
				// #bc-send-error by htmx itself. Server errors (4xx/5xx) are
				// reported by the console-wide toast and skipped here
				const ctx = e.detail.ctx;
				if (!ctx || !ctx.response || ctx.response.status >= 400) return;
				// The Stop button lives in the chat header (outside the
				// composer) and posts with hx-swap=none: surface an accepted
				// stop as a status line - the turn keeps running until the
				// agent acknowledges the cancel
				if (e.target.matches('[data-builder-cancel]')) {
					if (!ctx.hx.retarget) {
						const slot = document.getElementById('bc-send-error');
						if (slot) slot.innerHTML = '';
						this.setStatus('Stopping the agent…');
					}
					return;
				}
				if (!this.composer || !this.composer.contains(e.target)) return;
				// A rejected send (agent busy, session still starting) comes
				// back HTTP 200 with HX-Retarget and the rendered error block;
				// keep the text in the composer and skip the bubble, or the
				// chat would sit on a typing indicator that never resolves
				if (ctx.hx.retarget) return;
				const errSlot = document.getElementById('bc-send-error');
				if (errSlot) errSlot.innerHTML = '';
				const area = this.composer.querySelector('textarea[name=message]');
				if (area && area.value.trim()) {
					this.appendBubble('chat-end chat-bubble-primary', area.value.trim());
					area.value = '';
					this.showTyping();
				}
			};
			document.body.addEventListener('htmx:after:request', this.onAfterRequest);

			// Preview refresh on demand
			this.onRefreshClick = (e) => {
				const btn = e.target.closest('[data-builder-refresh]');
				if (btn) this.refreshPreview();
			};
			document.body.addEventListener('click', this.onRefreshClick);

			// Enter sends, Shift+Enter inserts a newline (chat convention)
			const area = this.composer && this.composer.querySelector('textarea[name=message]');
			if (area) {
				// A draft carried over a refresh of the session content (saved
				// by the replaced element's disconnectedCallback)
				if (pendingDraft && pendingDraft.url === location.pathname + location.search && !area.value) {
					area.value = pendingDraft.text;
					if (pendingDraft.focused && !area.disabled) {
						area.focus();
						area.setSelectionRange(area.value.length, area.value.length);
					}
				}
				pendingDraft = null;
				// document.activeElement is already gone when the element is
				// disconnected: track the composer focus for the restore
				this.areaFocused = document.activeElement === area;
				area.addEventListener('focus', () => { this.areaFocused = true; });
				area.addEventListener('blur', () => { this.areaFocused = false; });
				area.addEventListener('keydown', (e) => {
					// Enter while an IME composition is open confirms the
					// composition, it must not send the half-typed message
					if (e.isComposing || e.keyCode === 229) return;
					if (e.key === 'Enter' && !e.shiftKey) {
						e.preventDefault();
						const btn = this.composer.querySelector('button[type=submit]');
						if (area.value.trim() && btn && !btn.disabled) this.composer.requestSubmit();
					}
				});
			}

			// Only stream when the session has a running sandbox. A detached
			// or published session has no live sandbox, so the event stream
			// would immediately return "no running sandbox" - the transcript
			// is already rendered and Resume re-establishes the stream
			if (this.hasAttribute('live')) {
				this.connect();
				// A page load mid-turn shows the agent as working right away
				// (skipped when a partial streaming bubble already shows it)
				if (this.turnActive) this.showTyping();
			} else {
				this.setStatus('Sandbox stopped - resume to continue');
			}
			this.scrollToEnd();
		}

		disconnectedCallback() {
			// A swap of the session content is removing this element and the
			// composer: save the unsent text as it is NOW. Capturing earlier
			// (when the refresh is requested) restored a follow-up which was
			// sent while the refresh was in flight, ready to be sent twice
			const area = this.composer && this.composer.querySelector('textarea[name=message]');
			pendingDraft = area && area.value
				? { url: location.pathname + location.search, text: area.value, focused: !!this.areaFocused }
				: null;
			if (this.aborter) this.aborter.abort();
			document.body.removeEventListener('htmx:after:request', this.onAfterRequest);
			document.body.removeEventListener('click', this.onRefreshClick);
		}

		setStatus(text) {
			if (this.statusEl) this.statusEl.textContent = text || '';
		}

		setTurnActive(active) {
			const page = this.closest('main') || document;
			const cancel = page.querySelector('[data-builder-cancel]');
			if (cancel) cancel.classList.toggle('hidden', !active);
			if (this.sendLocked || !this.composer) return;
			const btn = this.composer.querySelector('button[type=submit]');
			if (btn) btn.disabled = active;
		}

		// endTurn resets every piece of live-turn state: composer unlocked,
		// Stop hidden, typing gone, tool run and streaming bubble closed
		endTurn() {
			this.turnActive = false;
			this.setTurnActive(false);
			this.hideTyping();
			this.lastTool = null;
			this.toolLine = null;
			if (this.streaming) {
				this.streaming.closest('.chat').removeAttribute('data-bc-streaming');
				this.streaming = null;
				this.streamRaw = '';
			}
			this.setStatus('');
		}

		scrollToEnd() {
			if (this.transcript) this.transcript.scrollTop = this.transcript.scrollHeight;
		}

		appendBubble(cls, text) {
			this.hideTyping();
			this.lastTool = null;
			this.toolLine = null;
			const wrap = document.createElement('div');
			wrap.className = 'chat bc-anim ' + (cls.indexOf('chat-end') >= 0 ? 'chat-end' : 'chat-start');
			const bubble = document.createElement('div');
			bubble.className = 'chat-bubble whitespace-pre-wrap text-sm shadow-sm' +
				(cls.indexOf('chat-bubble-primary') >= 0 ? ' chat-bubble-primary' : ' bg-base-200 text-base-content');
			bubble.textContent = text;
			wrap.appendChild(bubble);
			this.transcript.appendChild(wrap);
			this.scrollToEnd();
			return bubble;
		}

		appendChip(text, cls) {
			this.hideTyping();
			this.lastTool = null;
			this.toolLine = null;
			const wrap = document.createElement('div');
			wrap.className = 'pl-1 bc-anim ' + cls;
			wrap.textContent = text;
			this.transcript.appendChild(wrap);
			this.scrollToEnd();
			if (this.turnActive) this.showTyping();
		}

		// Tool-call chips render the moment their event arrives (the user
		// watches what the agent is doing live). A run of tool calls shares
		// ONE line: repeats bump a ×N counter on the last chip, different
		// tools append a new chip to the same line; bubbles and errors end
		// the run
		appendToolChip(title, callId) {
			this.hideTyping();
			if (this.lastTool && this.lastTool.label === title && this.lastTool.line.isConnected) {
				this.lastTool.count++;
				const badge = this.lastTool.badge;
				badge.textContent = '×' + this.lastTool.count;
				// count only: a raw command title inside the bubble would be
				// unbounded (same reason the chip itself is ellipsis-capped)
				badge.setAttribute('data-tip', this.lastTool.count + ' tool calls');
				badge.classList.remove('hidden', 'bc-pop');
				void badge.offsetWidth; // restart the pop animation
				badge.classList.add('bc-pop');
				if (callId) this.toolChips[callId] = this.lastTool;
				this.scrollToEnd();
				if (this.turnActive) this.showTyping();
				return;
			}
			if (!this.toolLine || !this.toolLine.isConnected ||
				this.transcript.lastElementChild !== this.toolLine) {
				const line = document.createElement('div');
				line.className = 'pl-1 bc-anim flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-base-content/70';
				line.innerHTML =
					'<svg aria-hidden="true" class="w-3 h-3 shrink-0" viewBox="0 0 24 24" fill="none" ' +
					'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
					'<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 ' +
					'7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>';
				this.transcript.appendChild(line);
				this.toolLine = line;
			}
			const chip = document.createElement('span');
			chip.className = 'inline-flex items-center gap-1 font-mono bc-anim';
			const label = document.createElement('span');
			// raw agent commands can be very long: ellipsis-capped chip, full
			// text on the native title (accessibility.css .bc-tool-title)
			label.className = 'bc-tool-title';
			label.title = title;
			label.textContent = title;
			const badge = document.createElement('span');
			badge.className = 'badge badge-soft badge-primary badge-xs font-mono hidden tooltip tooltip-top';
			chip.append(label, badge);
			this.toolLine.appendChild(chip);
			this.lastTool = { label: title, line: this.toolLine, count: 1, badge: badge, el: label };
			if (callId) this.toolChips[callId] = this.lastTool;
			this.scrollToEnd();
			if (this.turnActive) this.showTyping();
		}

		// A failed tool call marks its chip in place; when the chip is not on
		// screen (the viewer connected mid-turn) the update renders standalone
		// - the server guarantees a title on update events for exactly this
		markToolFailed(event) {
			const entry = this.toolChips[event.tool_call_id];
			if (entry && entry.el && entry.el.isConnected) {
				entry.el.classList.add('text-error');
				entry.el.title = (event.title || entry.label) + ' failed';
			} else if (event.title) {
				this.appendChip(event.title + ' failed', 'text-error text-xs');
			}
		}

		// A stopped turn leaves its unfinished tool calls cancelled (ACP:
		// the client marks them, the agent may not send final updates):
		// their chips are muted in place
		markToolsCancelled() {
			for (const id in this.toolChips) {
				const entry = this.toolChips[id];
				if (entry.done || !entry.el || !entry.el.isConnected) continue;
				entry.el.classList.add('opacity-50', 'line-through');
				entry.el.title = entry.label + ' (cancelled)';
				entry.done = true;
			}
		}

		// Typing indicator: a small bouncing-dots bubble shown while the
		// agent works between visible outputs
		showTyping() {
			if (this.typingEl || this.streaming || !this.transcript) return;
			const wrap = document.createElement('div');
			wrap.className = 'chat chat-start bc-anim';
			wrap.setAttribute('data-bc-typing', '');
			wrap.innerHTML = '<div class="chat-bubble bg-base-200 text-base-content py-2">' +
				'<span class="bc-typing" role="status" aria-label="The agent is working">' +
				'<span></span><span></span><span></span></span></div>';
			this.transcript.appendChild(wrap);
			this.typingEl = wrap;
			this.scrollToEnd();
		}

		hideTyping() {
			if (this.typingEl) {
				this.typingEl.remove();
				this.typingEl = null;
			}
		}

		refreshPreview() {
			const frame = document.getElementById('builder-preview');
			if (frame) {
				// eslint-disable-next-line no-self-assign
				frame.src = frame.src;
			}
		}

		handleEvent(event) {
			switch (event.kind) {
				case 'agent_chunk':
					if (!this.streaming) {
						this.streaming = this.appendBubble('chat-start', '');
						this.streaming.classList.add('bc-md');
						this.streaming.closest('.chat').setAttribute('data-bc-streaming', '');
						this.streamRaw = '';
					}
					// separate message parts around tool calls (the server
					// inserts the same break in the durable transcript)
					if (this.pendingBreak && this.streamRaw && !this.streamRaw.endsWith('\n') &&
						!event.text.startsWith('\n')) {
						this.streamRaw += '\n\n';
					}
					this.pendingBreak = false;
					this.streamRaw += event.text;
					this.streaming.innerHTML = mdRender(this.streamRaw.replace(/^\s+/, ''));
					this.scrollToEnd();
					break;
				case 'thought_chunk':
					this.pendingBreak = true;
					this.setStatus('The agent is thinking…');
					break;
				case 'tool_call':
					this.pendingBreak = true;
					this.appendToolChip(event.title || event.tool_kind || 'tool call', event.tool_call_id);
					this.setStatus('The agent is working…');
					break;
				case 'tool_call_update':
					if (event.tool_status === 'failed') this.markToolFailed(event);
					if (event.tool_status === 'completed' || event.tool_status === 'failed') {
						const entry = this.toolChips[event.tool_call_id];
						if (entry) entry.done = true;
					}
					break;
				case 'turn_started':
					this.turnActive = true;
					this.setTurnActive(true);
					this.setStatus('The agent is working…');
					this.showTyping();
					break;
				case 'turn_done':
					this.endTurn();
					// Non-natural endings deserve a visible mark: without one a
					// stopped/limited turn just goes quiet mid-thought
					if (event.stop_reason === 'cancelled') {
						this.markToolsCancelled();
						this.appendChip('Turn stopped', 'text-base-content/70 text-xs');
					} else if (event.stop_reason === 'refusal') {
						// the agent drops the refused prompt from its context
						this.appendChip('The agent declined to continue; the last message is not part of its context - rephrase it', 'text-error text-xs');
					} else if (event.stop_reason === 'max_tokens' || event.stop_reason === 'max_turn_requests') {
						this.appendChip('The turn hit the agent’s ' +
							(event.stop_reason === 'max_tokens' ? 'token' : 'request') +
							' limit - send a message to continue', 'text-warning text-xs');
					}
					this.refreshPreview();
					// pick up preview creation / status changes (the refresh
					// replaces this element and the composer: the draft is
					// carried over by disconnectedCallback)
					if (window.htmx) window.htmx.trigger('#session-content', 'builder-turn-done');
					break;
				case 'error':
					// A failed turn emits error + a ready status but no
					// turn_done: unlock the composer here or Send stays dead
					// until a manual page refresh
					this.endTurn();
					this.appendChip(event.text, 'text-error text-xs whitespace-pre-wrap');
					break;
				case 'status':
					if (event.status === 'building image') this.setStatus('Building the sandbox image (first run can take a few minutes)…');
					else if (event.status === 'starting sandbox') this.setStatus('Starting the agent sandbox…');
					else if (event.status === 'detached' || event.status === 'error') {
						// the sandbox is gone: no turn can be running
						this.endTurn();
						this.setStatus('Sandbox stopped');
					}
					break;
			}
		}

		async connect() {
			if (this.aborter) this.aborter.abort();
			this.aborter = new AbortController();
			const url = this.getAttribute('stream');
			if (!url) return;
			try {
				const resp = await fetch(url, { signal: this.aborter.signal });
				if (!resp.ok || !resp.body) throw new Error('stream unavailable');
				this.failures = 0;
				const reader = resp.body.getReader();
				const decoder = new TextDecoder();
				let buf = '';
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					buf += decoder.decode(value, { stream: true });
					let idx;
					while ((idx = buf.indexOf('\n')) >= 0) {
						const line = buf.slice(0, idx).trim();
						buf = buf.slice(idx + 1);
						if (!line) continue;
						if (line.startsWith('error:')) {
							// The sandbox is gone (stopped/reaped between render
							// and connect). Show a clean resume hint, not the
							// raw "no running sandbox" error
							this.endTurn(); // no turn_done will arrive: unlock the composer
							this.setStatus(/no running sandbox/.test(line)
								? 'Sandbox stopped - resume to continue'
								: line);
							return; // session not live; no reconnect
						}
						try {
							this.handleEvent(JSON.parse(line));
						} catch (e) { /* ignore malformed lines */ }
					}
				}
			} catch (e) {
				if (this.aborter.signal.aborted) return;
			}
			// Retry failed connections after 2s and 4s. Opening a stream
			// resets the count, so a completed stream starts again after 2s
			this.failures++;
			if (this.failures <= 2 && document.contains(this)) {
				setTimeout(() => { if (document.contains(this)) this.connect(); }, 2000 * this.failures);
			} else {
				this.endTurn(); // no turn_done will arrive: unlock the composer
				this.setStatus('Live updates disconnected - the sandbox may be stopped');
			}
		}
	}

	customElements.define('builder-chat', BuilderChat);
})();

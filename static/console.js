// SPDX-License-Identifier: Apache-2.0
// Shared console page behaviors: theme toggle persistence, the nav drawer
// toggle, the Cmd/Ctrl-K search shortcut, styled confirm dialogs, navigation
// progress, and the <secret-input> / kv-table form components.

// ---- <secret-input> ----------------------------------------------------
// A value input with a "store as secret" button: the typed value (or a
// picked file) is POSTed to the console's /secrets/store endpoint, which
// encrypts it into the db secrets provider; the input is then replaced with
// the returned {{secret ...}} template reference. Light DOM (no shadow root)
// so daisyui styles, native form participation and htmx all work. The
// element renders purely from its attributes:
//
//   name        form field name of the inner input (posts with the form)
//   value       current value; a {{secret ...}} ref renders the locked state
//   prefix      secret name prefix for generated names (context specific)
//   endpoint    the store URL, "<app path>/secrets/store"
//   input-id    id for the inner input (label for= target)
//   placeholder inner input placeholder
//   masked      render the value input as type=password until stored
//   small       compact sizing, for inline forms (input-sm/btn-sm)
//   file        offer a file picker; the file content is stored base64
//   can-create  present when the user holds secret:create; else lock disabled
//   can-delete  present when the user holds secret:delete; unlocking a
//               stored field then offers deleting the secret from the db
//   error       inline error message (set by the store fragment on failure)
//   description recorded as the secret description on store
//
// The store response fragment is a fresh <secret-input> tag which upgrades
// and re-renders on insertion. This script loads in <head> before the body
// is parsed, so elements upgrade during parsing and there is no flash of
// un-upgraded content on page loads.

function looksLikeSecretRef(value) {
	const trimmed = (value || '').trim();
	return trimmed.startsWith('{{') && /^\{\{\s*secret(_from)?\s/.test(trimmed);
}

// Extracts provider/name from a {{secret "name"}} or
// {{secret_from "provider" "name"}} reference; null when it does not match
// (hand-written refs stay untouched, only clear-not-delete is offered)
function parseSecretRef(value) {
	const trimmed = (value || '').trim();
	let m = /^\{\{\s*secret\s+"([^"]+)"\s*\}\}$/.exec(trimmed);
	if (m) {
		return { provider: '', name: m[1] };
	}
	m = /^\{\{\s*secret_from\s+"([^"]+)"\s+"([^"]+)"\s*\}\}$/.exec(trimmed);
	if (m) {
		return { provider: m[1], name: m[2] };
	}
	return null;
}

class SecretInput extends HTMLElement {
	connectedCallback() {
		this.render();
	}

	get value() {
		const input = this.querySelector('input[data-role="value"]');
		return input ? input.value : this.getAttribute('value') || '';
	}

	render() {
		const name = this.getAttribute('name') || '';
		const value = this.getAttribute('value') || '';
		const stored = looksLikeSecretRef(value);
		const canCreate = this.hasAttribute('can-create');
		const masked = this.hasAttribute('masked') && !stored;
		const inputId = this.getAttribute('input-id');
		const error = this.getAttribute('error');

		this.replaceChildren();
		const join = document.createElement('div');
		join.className = 'join w-full';

		const input = document.createElement('input');
		input.type = masked ? 'password' : 'text';
		input.name = name;
		input.value = value;
		input.autocomplete = 'off';
		input.spellcheck = false;
		input.dataset.role = 'value';
		input.className = this.hasAttribute('small')
			? 'input input-sm w-full font-mono text-xs join-item'
			: 'input w-full font-mono text-sm join-item';
		if (inputId) {
			// A page label targets the input via for=; otherwise give the
			// input an accessible name itself
			input.id = inputId;
		} else {
			// "params_value" -> "params value", "value" -> "value"
			const base = name.replace(/_?value$/, '');
			input.setAttribute('aria-label', base ? base + ' value' : 'value');
		}
		if (this.getAttribute('placeholder')) {
			input.placeholder = this.getAttribute('placeholder');
		}
		if (stored) {
			input.readOnly = true;
			input.classList.add('bg-base-200', 'tooltip', 'tooltip-top');
			input.setAttribute('data-tip', 'Stored secret reference');
		}
		join.appendChild(input);

		if (stored) {
			join.appendChild(this.makeButton('secret-unlock',
				this.hasAttribute('can-delete')
					? 'Stored as a secret - click to replace or delete it'
					: 'Stored as a secret - click to clear and enter a new value',
				false, () => this.unlockClicked()));
		} else {
			if (this.hasAttribute('file')) {
				const fileInput = document.createElement('input');
				fileInput.type = 'file';
				fileInput.hidden = true;
				fileInput.addEventListener('change', () => this.fileChosen(fileInput));
				this.appendChild(fileInput);
				join.appendChild(this.makeButton('secret-file',
					canCreate ? 'Store a file as a secret' : 'requires secret:create',
					!canCreate, () => fileInput.click()));
			}
			const lock = this.makeButton('secret-lock',
				canCreate ? 'Encrypt and store as a secret' : 'requires secret:create',
				!canCreate, canCreate ? () => this.lockClicked() : null);
			if (canCreate) {
				// hx- attributes only on the enabled button: a disabled
				// button with hx-disable matches the in-flight spinner
				// CSS and would show a permanent spinner. The request fires
				// on the custom event (not click): the click first opens the
				// description dialog, which triggers the event on confirm
				lock.setAttribute('hx-post', this.getAttribute('endpoint') || '');
				lock.setAttribute('hx-trigger', 'secret-store');
				lock.setAttribute('hx-target', 'closest secret-input');
				lock.setAttribute('hx-swap', 'outerHTML');
				// The button sits inside the page form, whose fields htmx
				// collects into the request body; configRequest replaces
				// that body with the component's own parameters
				lock.setAttribute('hx-disable', 'this');
			}
			join.appendChild(lock);
		}
		this.insertBefore(join, this.firstChild);

		if (error) {
			const line = document.createElement('p');
			line.className = 'text-xs text-error mt-1';
			line.textContent = error;
			this.appendChild(line);
		}

		if (!this.dataset.wired) {
			this.dataset.wired = 'true';
			this.addEventListener('htmx:config:request', (event) => this.configRequest(event));
		}

		// Wire the hx- attributes of the freshly rendered buttons. Needed on
		// every render, not just insertion: an error/undo re-render creates a
		// new lock button which htmx has not seen. Also covers kv-table row
		// clones (htmx only auto-processes its own swaps). During the initial
		// page parse htmx is already loaded (both scripts are in <head>), and
		// re-processing already initialized nodes is safe
		if (window.htmx) {
			window.htmx.process(this);
		}
	}

	makeButton(icon, tip, disabled, onClick) {
		const btn = document.createElement('button');
		btn.type = 'button';
		// daisy tooltip like the rest of the console; left, over the input,
		// which always has room (the button is the right end of the join)
		btn.className = this.hasAttribute('small')
			? 'btn btn-sm btn-square join-item tooltip tooltip-left'
			: 'btn btn-square join-item tooltip tooltip-left';
		btn.setAttribute('data-tip', tip);
		btn.setAttribute('aria-label', tip);
		btn.disabled = disabled;
		btn.innerHTML = SecretInput.icons[icon];
		if (onClick) {
			btn.addEventListener('click', onClick);
		}
		return btn;
	}

	lockClicked() {
		// Prompt for an optional secret description before storing. An
		// invalid value skips the dialog and fires the request anyway, so
		// configRequest renders its usual inline error. Cancel leaves the
		// field exactly as it was
		const fire = () => {
			const lock = this.querySelector('button[hx-post]');
			if (lock && window.htmx) {
				window.htmx.trigger(lock, 'secret-store');
			}
		};
		if (!this.pendingFile) {
			const value = this.value.trim();
			if (!value || looksLikeSecretRef(value)) {
				fire();
				return;
			}
		}
		showSecretDescriptionDialog(this.getAttribute('description') || '',
			this.getAttribute('prefix') || '',
			(store) => {
				this.pendingStore = store;
				fire();
			},
			() => {
				this.pendingFile = null;
			});
	}

	unlockClicked() {
		// With secret:delete held, unlocking offers deleting the stored
		// secret from the database; otherwise (or for a hand-written ref the
		// component cannot parse) the field is just cleared, keeping the secret
		const ref = parseSecretRef(this.value);
		if (!ref || !this.hasAttribute('can-delete')) {
			this.makeEditable();
			return;
		}
		showSecretUnlockDialog(ref.name,
			() => this.makeEditable(),
			() => this.deleteSecret(ref));
	}

	deleteSecret(ref) {
		// POST to the delete endpoint; the response fragment replaces this
		// element (empty editable field on success, locked state + error
		// message on failure). configRequest injects the parameters
		this.deleteParams = ref;
		if (window.htmx) {
			window.htmx.ajax('POST',
				(this.getAttribute('endpoint') || '').replace(/\/store$/, '/delete'),
				{ source: this, target: this, swap: 'outerHTML' });
		}
	}

	makeEditable() {
		// Clearing the reference does not delete the stored secret; the field
		// just goes back to accepting a plain value
		this.removeAttribute('value');
		this.removeAttribute('error');
		this.render();
		const input = this.querySelector('input[data-role="value"]');
		if (input) {
			input.focus();
		}
	}

	fileChosen(fileInput) {
		const file = fileInput.files && fileInput.files[0];
		// Reset the selection: picking the same file again after a cancelled
		// or failed store must fire change again
		fileInput.value = '';
		if (!file) {
			return;
		}
		if (file.size > 1024 * 1024) {
			this.showError('file is larger than the 1MB secret size limit');
			return;
		}
		const reader = new FileReader();
		reader.onload = () => {
			// readAsDataURL result is "data:<mime>;base64,<data>"
			this.pendingFile = {
				b64: String(reader.result).split(',', 2)[1] || '',
				name: file.name,
			};
			this.lockClicked();
		};
		reader.onerror = () => this.showError('could not read the file');
		reader.readAsDataURL(file);
	}

	showError(message) {
		this.setAttribute('error', message);
		this.render();
	}

	configRequest(event) {
		// The store/delete requests originate inside the page form, whose
		// fields htmx collected into ctx.request.body (a FormData) - they
		// would collide with the store parameters (e.g. "name"). Replace
		// the body with the component's own parameters
		const params = new FormData();
		event.detail.ctx.request.body = params;
		const set = (key, val) => params.set(key, val);
		const del = this.deleteParams;
		if (del) {
			// Delete request (deleteSecret): name/provider parsed from the
			// reference; the ref itself re-renders the locked state on failure
			this.deleteParams = null;
			set('name', del.name);
			set('provider', del.provider || '');
			set('ref', this.getAttribute('value') || '');
			this.echoRenderAttrs(set);
			return;
		}
		const file = this.pendingFile;
		this.pendingFile = null;
		if (!file) {
			const value = this.value.trim();
			if (!value) {
				event.preventDefault();
				this.showError('enter a value to store as a secret');
				return;
			}
			if (looksLikeSecretRef(value)) {
				event.preventDefault();
				this.showError('the value is already a secret reference');
				return;
			}
			set('value', value);
		} else {
			set('value_b64', file.b64);
			set('source_file', file.name);
		}
		this.echoRenderAttrs(set);
		const store = this.pendingStore;
		if (store) {
			this.pendingStore = null;
			// Dialog values win over the preset attributes echoed above. The
			// store_* keys drive only this store; the element's own prefix
			// attribute is untouched for later stores
			set('description', store.description);
			if (store.key) {
				set('store_key', store.key);
			} else if (store.prefix) {
				set('store_prefix', store.prefix);
			}
		}
	}

	// Echo the rendering attributes so the response fragment can reproduce
	// this element
	echoRenderAttrs(set) {
		set('field', this.getAttribute('name') || '');
		set('prefix', this.getAttribute('prefix') || '');
		for (const attr of ['input-id', 'placeholder', 'description']) {
			if (this.getAttribute(attr)) {
				set(attr.replace('-', '_'), this.getAttribute(attr));
			}
		}
		for (const flag of ['masked', 'file', 'small']) {
			if (this.hasAttribute(flag)) {
				set(flag, 'true');
			}
		}
	}
}
SecretInput.icons = {
	// heroicons mini: lock-closed, lock-open, paper-clip (MIT)
	'secret-lock':
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="size-4" aria-hidden="true">' +
		'<path fill-rule="evenodd" d="M10 1a4.5 4.5 0 0 0-4.5 4.5V9H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-.5V5.5A4.5 4.5 0 0 0 10 1Zm3 8V5.5a3 3 0 1 0-6 0V9h6Z" clip-rule="evenodd"/></svg>',
	'secret-unlock':
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="size-4 text-success" aria-hidden="true">' +
		'<path d="M14.5 1A4.5 4.5 0 0 0 10 5.5V9H3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-1.5V5.5a3 3 0 1 1 6 0v2.75a.75.75 0 0 0 1.5 0V5.5A4.5 4.5 0 0 0 14.5 1Z"/></svg>',
	'secret-file':
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="size-4" aria-hidden="true">' +
		'<path fill-rule="evenodd" d="M15.621 4.379a3 3 0 0 0-4.242 0l-7 7a3 3 0 0 0 4.241 4.243h.001l.497-.5a.75.75 0 0 1 1.064 1.057l-.498.501-.002.002a4.5 4.5 0 0 1-6.364-6.364l7-7a4.5 4.5 0 0 1 6.368 6.36l-3.455 3.553A2.625 2.625 0 1 1 9.52 9.52l3.45-3.451a.75.75 0 1 1 1.061 1.06l-3.45 3.451a1.125 1.125 0 0 0 1.587 1.595l3.454-3.553a3 3 0 0 0 0-4.242Z" clip-rule="evenodd"/></svg>',
};
customElements.define('secret-input', SecretInput);

// Three-way dialog shown when unlocking a stored secret-input with
// secret:delete held: keep the stored secret (the field is just cleared) or
// also delete it from the database. Cancel/Escape leaves the field locked.
function showSecretUnlockDialog(name, onKeep, onDelete) {
	let dialog = document.getElementById('secret-unlock-dialog');
	if (!dialog) {
		dialog = document.createElement('dialog');
		dialog.id = 'secret-unlock-dialog';
		dialog.className = 'modal';
		dialog.setAttribute('aria-labelledby', 'secret-unlock-title');
		dialog.setAttribute('aria-describedby', 'secret-unlock-text');
		dialog.innerHTML =
			'<div class="modal-box max-w-md">' +
			'<h3 id="secret-unlock-title" class="text-base font-semibold mb-2">Stop using this secret?</h3>' +
			'<p id="secret-unlock-text" class="text-sm text-base-content/70 break-words"></p>' +
			'<div class="modal-action mt-5">' +
			'<button id="secret-unlock-cancel" class="btn btn-ghost btn-sm">Cancel</button>' +
			'<button id="secret-unlock-keep" class="btn btn-sm btn-primary">Keep secret</button>' +
			'<button id="secret-unlock-delete" class="btn btn-sm btn-error">Delete secret</button>' +
			'</div></div>' +
			'<form method="dialog" class="modal-backdrop"><button>close</button></form>';
		document.body.appendChild(dialog);
		const run = (which) => {
			const actions = dialog.pendingActions;
			dialog.pendingActions = null;
			dialog.close();
			if (actions && actions[which]) {
				actions[which]();
			}
		};
		dialog.querySelector('#secret-unlock-cancel').addEventListener('click', () => dialog.close());
		dialog.querySelector('#secret-unlock-keep').addEventListener('click', () => run('keep'));
		dialog.querySelector('#secret-unlock-delete').addEventListener('click', () => run('delete'));
		dialog.addEventListener('close', () => {
			dialog.pendingActions = null;
		});
	}

	dialog.querySelector('#secret-unlock-text').innerText =
		'The field goes back to accepting a plain value. Should the stored secret "' +
		name + '" also be deleted from the database? Deleting can break other ' +
		'apps or settings that still reference this secret.';
	dialog.pendingActions = { keep: onKeep, delete: onDelete };
	dialog.showModal();
	// Focus Cancel so Enter does not trigger an action by accident
	dialog.querySelector('#secret-unlock-cancel').focus();
}

// Dialog shown when the lock button is clicked: how the secret is named
// (a generated name from an editable prefix - the default - or an exact
// name typed by the user) plus an optional description recorded on the
// secret. Store proceeds; Cancel/Escape/backdrop leaves the field untouched
function showSecretDescriptionDialog(initialDesc, prefix, onStore, onCancel) {
	let dialog = document.getElementById('secret-desc-dialog');
	if (!dialog) {
		dialog = document.createElement('dialog');
		dialog.id = 'secret-desc-dialog';
		dialog.className = 'modal';
		dialog.setAttribute('aria-labelledby', 'secret-desc-title');
		dialog.innerHTML =
			'<div class="modal-box max-w-md">' +
			'<h3 id="secret-desc-title" class="text-base font-semibold mb-2">Store as a secret</h3>' +
			'<p class="text-sm text-base-content/70 mb-3">The value is encrypted into the secret store ' +
			'and the field keeps a reference to it.</p>' +
			'<fieldset class="mb-3">' +
			'<legend class="block text-sm font-medium mb-1">Secret name</legend>' +
			'<label class="flex items-center gap-2 text-sm cursor-pointer mb-1">' +
			'<input type="radio" name="secret-desc-mode" id="secret-desc-mode-prefix" class="radio radio-xs radio-primary" checked />' +
			'Generated, from a name prefix</label>' +
			'<div class="flex items-center gap-2 mb-2 pl-6">' +
			'<input id="secret-desc-prefix" type="text" autocomplete="off" spellcheck="false" ' +
			'aria-label="secret name prefix" class="input input-sm w-full font-mono text-xs" />' +
			'<span class="text-xs text-base-content/70 whitespace-nowrap">+ random suffix</span></div>' +
			'<label class="flex items-center gap-2 text-sm cursor-pointer mb-1">' +
			'<input type="radio" name="secret-desc-mode" id="secret-desc-mode-key" class="radio radio-xs radio-primary" />' +
			'Exact name</label>' +
			'<div class="pl-6">' +
			'<input id="secret-desc-key" type="text" autocomplete="off" spellcheck="false" disabled ' +
			'placeholder="my_secret_name" aria-label="exact secret name" class="input input-sm w-full font-mono text-xs" /></div>' +
			'<p id="secret-desc-error" class="text-xs text-error mt-1" hidden></p>' +
			'</fieldset>' +
			'<label class="block text-sm font-medium mb-1" for="secret-desc-input">Description (optional)</label>' +
			'<input id="secret-desc-input" type="text" autocomplete="off" ' +
			'placeholder="what this secret is for" class="input w-full text-sm" />' +
			'<div class="modal-action mt-5">' +
			'<button id="secret-desc-cancel" class="btn btn-ghost btn-sm">Cancel</button>' +
			'<button id="secret-desc-store" class="btn btn-sm btn-primary">Store secret</button>' +
			'</div></div>' +
			'<form method="dialog" class="modal-backdrop"><button>close</button></form>';
		document.body.appendChild(dialog);
		const input = dialog.querySelector('#secret-desc-input');
		const prefixRadio = dialog.querySelector('#secret-desc-mode-prefix');
		const keyRadio = dialog.querySelector('#secret-desc-mode-key');
		const prefixInput = dialog.querySelector('#secret-desc-prefix');
		const keyInput = dialog.querySelector('#secret-desc-key');
		const errorLine = dialog.querySelector('#secret-desc-error');
		const syncMode = () => {
			prefixInput.disabled = keyRadio.checked;
			keyInput.disabled = prefixRadio.checked;
			errorLine.hidden = true;
		};
		prefixRadio.addEventListener('change', syncMode);
		keyRadio.addEventListener('change', syncMode);
		const store = () => {
			const exact = keyRadio.checked;
			const prefixVal = prefixInput.value.trim();
			const keyVal = keyInput.value.trim();
			if (exact ? !keyVal : !prefixVal) {
				errorLine.textContent = exact ? 'enter the secret name' : 'enter a name prefix';
				errorLine.hidden = false;
				(exact ? keyInput : prefixInput).focus();
				return;
			}
			const actions = dialog.pendingActions;
			dialog.pendingActions = null;
			dialog.close();
			if (actions && actions.store) {
				actions.store({
					description: input.value.trim(),
					prefix: exact ? '' : prefixVal,
					key: exact ? keyVal : '',
				});
			}
		};
		dialog.querySelector('#secret-desc-store').addEventListener('click', store);
		dialog.querySelector('#secret-desc-cancel').addEventListener('click', () => dialog.close());
		for (const el of [input, prefixInput, keyInput]) {
			el.addEventListener('keydown', (event) => {
				if (event.key === 'Enter') {
					event.preventDefault();
					store();
				}
			});
		}
		// Fires on every close path (cancel button, Escape, backdrop); the
		// store path clears pendingActions first so this is cancel-only
		dialog.addEventListener('close', () => {
			const actions = dialog.pendingActions;
			dialog.pendingActions = null;
			if (actions && actions.cancel) {
				actions.cancel();
			}
		});
	}

	dialog.querySelector('#secret-desc-input').value = initialDesc || '';
	dialog.querySelector('#secret-desc-prefix').value = prefix || '';
	dialog.querySelector('#secret-desc-key').value = '';
	dialog.querySelector('#secret-desc-mode-prefix').checked = true;
	dialog.querySelector('#secret-desc-mode-key').checked = false;
	dialog.querySelector('#secret-desc-prefix').disabled = false;
	dialog.querySelector('#secret-desc-key').disabled = true;
	dialog.querySelector('#secret-desc-error').hidden = true;
	dialog.pendingActions = { store: onStore, cancel: onCancel };
	dialog.showModal();
	dialog.querySelector('#secret-desc-input').focus();
}

// ---- kv-table row helpers ----------------------------------------------
// The kv_table template renders KEY=value rows (value is a <secret-input>)
// plus a <template> holding an empty row. Rows added from the template
// self-initialize: the secret-input upgrade happens on insertion

function addKvRow(btn) {
	const table = btn.closest('.kv-table');
	const template = table.querySelector('template');
	const row = template.content.firstElementChild.cloneNode(true);
	template.before(row);
	const key = row.querySelector('input');
	if (key) {
		key.focus();
	}
}

function removeKvRow(btn) {
	const table = btn.closest('.kv-table');
	const row = btn.closest('.kv-row');
	// Keep one row so the table never collapses to just the Add button
	if (table.querySelectorAll('.kv-row').length <= 1) {
		const key = row.querySelector('input');
		const secret = row.querySelector('secret-input');
		if (key) {
			key.value = '';
		}
		if (secret) {
			secret.removeAttribute('value');
			secret.removeAttribute('error');
			secret.render();
		}
		return;
	}
	row.remove();
}

// ---- binding-table row helpers ------------------------------------------
// The app form's service bindings section renders <select name=bindings>
// rows plus a <template> holding an empty row. Unlike the kv table, zero
// rows is a valid state (most apps have no bindings), so removing the last
// row removes it outright

function addBindingRow(btn) {
	const table = btn.closest('.binding-table');
	const template = table.querySelector('template');
	const row = template.content.firstElementChild.cloneNode(true);
	template.before(row);
	const select = row.querySelector('select');
	if (select) {
		select.focus();
	}
}

function removeBindingRow(btn) {
	btn.closest('.binding-row').remove();
}

// ---- op-form submit indicator ---------------------------------------------
// The full-page operation forms post via hx-post with a narrow target (the
// op_form block): while the request is in flight htmx adds .htmx-request to
// the form (CSS dims its submit buttons and blocks pointer clicks) and
// #page-progress shows via hx-indicator. The clicked submit button
// additionally gets the inline spinner: mark it from the submit event's
// submitter, since CSS cannot tell which of a form's buttons was clicked
// (e.g. Validate vs Create app)

document.addEventListener('htmx:before:request', (event) => {
	const submitter = event.detail.ctx?.request?.submitter;
	if (submitter && submitter.matches('button[type=submit]')) {
		submitter.classList.add('btn-inflight');
	}
});

document.addEventListener('htmx:finally:request', () => {
	// A successful submit swaps the form block (or redirects); clean up for
	// the responses that leave the page in place (validation errors kept in
	// the re-rendered block, server and network failures)
	for (const btn of document.querySelectorAll('.btn-inflight')) {
		btn.classList.remove('btn-inflight');
	}
});

// Close any open <details class="dropdown"> when clicking outside it
// (native details elements stay open otherwise). Capture phase so a click
// that opens one dropdown still closes the others
document.addEventListener('click', (event) => {
	for (const details of document.querySelectorAll('details.dropdown[open]')) {
		if (!details.contains(event.target)) {
			details.removeAttribute('open');
		}
	}
});

// Open/close the nav drawer from the hamburger button. The daisyui drawer is
// driven by the hidden #nav-drawer checkbox; the button keeps aria-expanded
// in sync (also when the overlay click closes the drawer)
function toggleNavDrawer(btn) {
	const drawer = document.getElementById('nav-drawer');
	if (!drawer) {
		return;
	}
	drawer.checked = !drawer.checked;
	btn.setAttribute('aria-expanded', drawer.checked ? 'true' : 'false');
	if (drawer.checked) {
		const nav = document.getElementById('main-nav');
		if (nav) {
			nav.focus();
		}
	}
}

// Dismiss the mobile sign-in strip for the rest of the browser session. The
// pre-paint head snippet reads the flag, so later pages never flash the strip
function dismissSigninStrip() {
	document.documentElement.setAttribute('data-signin-dismissed', '');
	try { sessionStorage.setItem('signin-strip-dismissed', '1'); } catch (e) { /* storage may be unavailable */ }
	syncSigninStripHeight();
}

// The phone tooltip hint bar (accessibility.css) sits at the bottom of the
// screen, where the sign-in strip is: publish the strip's current height
// (0 when dismissed or not shown) so the bar is placed above it. A tooltip
// cannot be stacked over the strip instead - the bubble is a pseudo element
// inside its host's stacking context
function syncSigninStripHeight() {
	const strip = document.getElementById('signin-strip');
	const height = strip ? strip.offsetHeight : 0;
	document.documentElement.style.setProperty('--signin-strip-h', height + 'px');
}
document.addEventListener('DOMContentLoaded', () => {
	const strip = document.getElementById('signin-strip');
	if (!strip) {
		return;
	}
	syncSigninStripHeight();
	if (window.ResizeObserver) {
		// Also fires when the strip is hidden (dismissed, or lg and wider)
		new ResizeObserver(syncSigninStripHeight).observe(strip);
	} else {
		window.addEventListener('resize', syncSigninStripHeight);
	}
});

// Show an error toast for failed API calls; replaces the previous message
// and auto-dismisses
function showApiError(message) {
	let toast = document.getElementById('api-error-toast');
	if (!toast) {
		toast = document.createElement('div');
		toast.id = 'api-error-toast';
		toast.className = 'toast toast-top toast-center z-50';
		toast.innerHTML =
			'<div role="alert" class="alert alert-error text-sm shadow-lg">' +
			'<span>✕</span><span id="api-error-text" class="break-all"></span>' +
			'<button class="btn btn-xs btn-ghost" ' +
			'onclick="this.closest(\'#api-error-toast\').remove()">Dismiss</button>' +
			'</div>';
		document.body.appendChild(toast);
	}
	document.getElementById('api-error-text').innerText = message;
	clearTimeout(showApiError.timer);
	showApiError.timer = setTimeout(() => toast.remove(), 8000);
}

// Open the reload-options dialog (the reload_dialog template define) for one
// app: fills in the path and hides the promotion choices for dev apps, which
// reload straight from source with nothing to promote. The dialog's form
// posts over HTMX and closes itself on submit
function showReloadDialog(path, isDev) {
	const dialog = document.getElementById('reload-dialog');
	if (!dialog) {
		return;
	}
	dialog.querySelector('#reload-dialog-path').innerText = path;
	dialog.querySelector('input[name=path]').value = path;
	const promote = dialog.querySelector('#reload-promote-group');
	if (promote) {
		promote.classList.toggle('hidden', !!isDev);
	}
	dialog.showModal();
	// Focus Cancel so Enter does not trigger the reload by accident
	dialog.querySelector('#reload-dialog-cancel').focus();
}

// Styled replacement for the native hx-confirm dialog. The confirm button
// picks up a destructive style when the question starts with Delete/Remove
function showConfirmDialog(question, onConfirm, onCancel) {
	let dialog = document.getElementById('confirm-dialog');
	if (!dialog) {
		dialog = document.createElement('dialog');
		dialog.id = 'confirm-dialog';
		dialog.className = 'modal';
		dialog.setAttribute('aria-labelledby', 'confirm-dialog-title');
		dialog.setAttribute('aria-describedby', 'confirm-dialog-text');
		dialog.innerHTML =
			'<div class="modal-box max-w-md">' +
			'<h3 id="confirm-dialog-title" class="text-base font-semibold mb-2">Please confirm</h3>' +
			'<p id="confirm-dialog-text" class="text-sm text-base-content/70 break-words"></p>' +
			'<div class="modal-action mt-5">' +
			'<button id="confirm-dialog-cancel" class="btn btn-ghost btn-sm">Cancel</button>' +
			'<button id="confirm-dialog-ok" class="btn btn-sm"></button>' +
			'</div></div>' +
			'<form method="dialog" class="modal-backdrop"><button>close</button></form>';
		document.body.appendChild(dialog);
		dialog.querySelector('#confirm-dialog-cancel').addEventListener('click', () => dialog.close());
		dialog.querySelector('#confirm-dialog-ok').addEventListener('click', () => {
			const confirm = dialog.pendingConfirm;
			dialog.pendingConfirm = null;
			dialog.close();
			if (confirm) {
				confirm();
			}
		});
		dialog.addEventListener('close', () => {
			// Closed without confirming (Cancel, Escape, backdrop): the
			// pending confirm is still set
			const cancel = dialog.pendingConfirm ? dialog.pendingCancel : null;
			dialog.pendingConfirm = null;
			dialog.pendingCancel = null;
			if (cancel) {
				cancel();
			}
		});
	}

	dialog.querySelector('#confirm-dialog-text').innerText = question;
	const okButton = dialog.querySelector('#confirm-dialog-ok');
	const destructive = /^(delete|remove)/i.exec(question);
	okButton.innerText = destructive ? destructive[0] : 'Confirm';
	okButton.className =
		'btn btn-sm transition-transform duration-150 active:scale-95 ' +
		(destructive ? 'btn-error' : 'btn-primary');

	dialog.pendingConfirm = onConfirm;
	dialog.pendingCancel = onCancel;
	dialog.showModal();
	// Focus Cancel so Enter does not trigger the action by accident
	dialog.querySelector('#confirm-dialog-cancel').focus();
}

// Show the top progress bar while navigating to the next page. Hidden again
// on pageshow, which also covers back/forward cache restores
function showNavProgress() {
	const bar = document.getElementById('nav-progress');
	if (bar) {
		bar.classList.add('active');
	}
}

window.addEventListener('pageshow', () => {
	const bar = document.getElementById('nav-progress');
	if (bar) {
		bar.classList.remove('active');
	}
});

// currentScheme is the console's effective theme: the persisted choice
// stamped on <html> pre-paint, else the system preference
function currentScheme() {
	const attr = document.documentElement.getAttribute('data-theme') || '';
	if (attr.endsWith('dark')) {
		return 'dark';
	}
	if (attr.endsWith('light')) {
		return 'light';
	}
	return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

// loadActionFrames starts the action viewer's frame (iframe[data-src]) with
// the console's theme passed as ?_cl_theme=, so the framed action page
// renders in the same theme and hides its own switcher. The src is set here
// rather than in the markup so the frame never loads twice
function loadActionFrames() {
	for (const frame of document.querySelectorAll('iframe[data-action-frame][data-src]')) {
		const url = new URL(frame.dataset.src, location.href);
		url.searchParams.set('_cl_theme', currentScheme());
		frame.src = url.toString();
	}
}

// postFrameTheme tells the framed action page about a theme switch
// (actions.js listens for the message and follows)
function postFrameTheme(theme) {
	for (const frame of document.querySelectorAll('iframe[data-action-frame]')) {
		if (frame.contentWindow) {
			frame.contentWindow.postMessage({ type: 'cl_theme', theme: theme }, location.origin);
		}
	}
}

document.addEventListener('DOMContentLoaded', () => {
	// Navigation feedback for regular link clicks and form submits
	document.body.addEventListener('click', (event) => {
		const link = event.target.closest('a[href]');
		if (
			!link ||
			event.defaultPrevented ||
			event.button !== 0 ||
			link.target === '_blank' ||
			link.origin !== location.origin ||
			link.getAttribute('href').startsWith('#') ||
			link.hasAttribute('hx-get') ||
			// Download links never navigate, so pageshow would never fire to
			// clear the progress bar
			link.hasAttribute('download') ||
			link.classList.contains('btn-disabled') ||
			event.metaKey ||
			event.ctrlKey ||
			event.shiftKey ||
			event.altKey
		) {
			return;
		}
		// Current-page links refresh the content in place instead of
		// navigating: a same-URL cross-document navigation repaints
		// WITHOUT a reliable view transition (Chrome intermittently skips
		// it), which flashes the page - and a preventDefault-only block
		// (the earlier anti-flicker fix) read as a dead control. The swap
		// re-renders <main> from a fresh GET (every page has exactly one
		// main), so the click visibly refreshes the data with the same
		// progress bar as a navigation. Through htmx.ajax (htmx 4: the
		// HX-Boosted header makes the server answer with the FULL page
		// where a plain HX-Request gets the partial; select picks the fresh
		// main and the outerHTML swap replaces the current one) so htmx
		// cleans up the old tree's polling and listeners and initializes
		// the new one. Requests from the same source serialize (default
		// hx-sync queue), so a double click refreshes twice, never races;
		// failures surface through the console-wide error toast, and an
		// expired session follows the HX-Redirect to the login page
		if (link.href === location.href && window.htmx) {
			event.preventDefault();
			const current = document.querySelector('main');
			if (!current) {
				return;
			}
			const bar = document.getElementById('nav-progress');
			if (bar) {
				bar.classList.add('active');
			}
			window.htmx
				.ajax('GET', location.href, {
					source: current,
					target: current,
					swap: 'outerHTML',
					select: 'main',
					headers: { 'HX-Boosted': 'true' },
				})
				.catch(() => {})
				.finally(() => {
					if (bar) {
						bar.classList.remove('active');
					}
				});
			return;
		}
		showNavProgress();
	});
	document.body.addEventListener('submit', (event) => {
		// HTMX-managed forms swap in place without navigating, so the
		// navigation progress bar would never clear for them; they have
		// their own hx-indicator
		const form = event.target;
		if (event.defaultPrevented || form.method === 'dialog' || event.submitter?.formMethod === 'dialog') {
			return;
		}
		if (form && form.matches && form.matches('[hx-post], [hx-get], [hx-put], [hx-patch], [hx-delete]')) {
			return;
		}
		showNavProgress();
	});

	// Generic error handling for all HTMX API calls. htmx:error covers
	// failed fetches (server not reachable), timeouts and swap failures;
	// htmx:response:error the 4xx/5xx responses, which the htmx-config
	// noSwap setting (layout head) keeps out of the target
	document.body.addEventListener('htmx:error', (event) => {
		const error = event.detail.error;
		if (error && error.name === 'AbortError') {
			return; // a request superseded or cancelled on purpose
		}
		showApiError('API call failed: ' + (error && error.message ? error.message : 'server is not reachable'));
	});
	document.body.addEventListener('htmx:response:error', (event) => {
		const ctx = event.detail.ctx;
		showApiError('API call failed: ' + (ctx.text || ctx.response.raw.statusText));
	});

	// Render hx-confirm questions in a styled dialog instead of the native
	// browser confirm. htmx 4 awaits issueRequest/dropRequest once the
	// event is cancelled; a dismissed dialog must drop the request, or the
	// element's request queue stays blocked behind the pending confirm
	document.body.addEventListener('htmx:confirm', (event) => {
		const question = event.detail.ctx?.confirm;
		if (!question) {
			return; // element has no hx-confirm set
		}
		event.preventDefault();
		showConfirmDialog(question, () => event.detail.issueRequest(), () => event.detail.dropRequest());
	});
	// Persist the user's theme choice. The toggle's initial state is set by
	// an inline script next to it in the sidebar, before first paint, so the
	// swap animation does not play on page load
	const toggle = document.getElementById('theme-toggle');
	if (toggle) {
		toggle.addEventListener('change', (event) => {
			const theme = event.target.checked ? 'light' : 'dark';
			document.documentElement.setAttribute('data-theme', 'openrun-' + theme);
			try { localStorage.setItem('theme', theme); } catch (e) { /* storage may be unavailable */ }
			postFrameTheme(theme);
		});
	}
	loadActionFrames();

	// Keep the hamburger's aria-expanded in sync when the drawer is closed
	// by the overlay click instead of the button
	const drawer = document.getElementById('nav-drawer');
	if (drawer) {
		drawer.addEventListener('change', () => {
			for (const btn of document.querySelectorAll('[aria-controls="main-nav"]')) {
				btn.setAttribute('aria-expanded', drawer.checked ? 'true' : 'false');
			}
		});
	}

	// Cmd/Ctrl-K focuses the search box; Escape clears it (or closes the
	// nav drawer when it is open)
	document.addEventListener('keydown', (event) => {
		if (event.key == 'Escape') {
			const drawer = document.getElementById('nav-drawer');
			if (drawer && drawer.checked) {
				drawer.checked = false;
				drawer.dispatchEvent(new Event('change'));
				const btn = document.querySelector('[aria-controls="main-nav"]');
				if (btn) {
					btn.focus();
				}
				return;
			}
		}
		const search = document.getElementById('page-search');
		if (!search) {
			return;
		}
		if ((event.metaKey || event.ctrlKey) && event.key == 'k') {
			event.preventDefault();
			search.focus();
			search.select();
		} else if (
			event.key == 'Escape' &&
			document.activeElement == search &&
			search.value != ''
		) {
			search.value = '';
			search.dispatchEvent(new Event('input'));
		}
	});
});

// Copy the export text of the nearest config/diff pane (Config and Compare
// tabs). Spacer rows (the blank alignment lines of the other side) are
// skipped so the copied text is the real config
function copyDiffPane(button) {
	const scope = button.closest('.card') || button.closest('#config-pane');
	if (!scope) {
		return;
	}
	const code = scope.querySelector('.diff-code');
	if (!code) {
		return;
	}
	const lines = [];
	code.querySelectorAll('.diff-row').forEach((row) => {
		const text = row.querySelector('.diff-tx');
		if (text && text.getAttribute('data-spacer') !== 'true') {
			lines.push(text.textContent);
		}
	});
	copyText(button, lines.join('\n') + '\n');
}

// Write a text to the clipboard. navigator.clipboard only exists in secure
// contexts (https, localhost): a console reached over plain http falls
// back to a hidden textarea + execCommand
function writeClipboard(text) {
	if (navigator.clipboard && navigator.clipboard.writeText) {
		return navigator.clipboard.writeText(text);
	}
	return new Promise((resolve, reject) => {
		const area = document.createElement('textarea');
		area.value = text;
		area.setAttribute('readonly', '');
		area.style.position = 'fixed';
		area.style.opacity = '0';
		document.body.appendChild(area);
		area.select();
		let ok = false;
		try {
			ok = document.execCommand('copy');
		} catch (e) {
			ok = false;
		}
		area.remove();
		if (ok) {
			resolve();
		} else {
			reject(new Error('copy failed'));
		}
	});
}

// Copy a text to the clipboard with a "Copied" flash on the button (the
// app detail MCP url, the MCP page commands)
function copyText(button, text) {
	writeClipboard(text).then(() => {
		// An icon button has no label to swap: its tooltip says "Copied"
		// (and is held open) instead
		if (button.querySelector('svg')) {
			if (button.dataset.copyTip === undefined) {
				button.dataset.copyTip = button.dataset.tip || '';
			}
			button.dataset.tip = 'Copied';
			button.classList.add('tooltip', 'tooltip-open');
			clearTimeout(button.copyTimer);
			button.copyTimer = setTimeout(() => {
				button.dataset.tip = button.dataset.copyTip;
				delete button.dataset.copyTip;
				button.classList.remove('tooltip-open');
			}, 1200);
			return;
		}
		// The label is remembered once: a second click during the flash
		// would otherwise capture "Copied" as the label to restore
		if (button.dataset.copyLabel === undefined) {
			button.dataset.copyLabel = button.innerText;
		}
		button.innerText = 'Copied';
		clearTimeout(button.copyTimer);
		button.copyTimer = setTimeout(() => {
			button.innerText = button.dataset.copyLabel;
			delete button.dataset.copyLabel;
		}, 1200);
	}).catch(() => showApiError('Could not copy to the clipboard'));
}

// Copy the command of the nearest command row (command_row define)
function copyCommand(button) {
	const row = button.closest('[data-command]');
	const code = row && row.querySelector('code');
	if (code) {
		copyText(button, code.textContent);
	}
}

// The MCP page connect-command builder: a [data-mcp-builder] holds the
// endpoint base url, the server's default login and the MCP server name;
// its login select (name=mcp_login) and apps glob input (name=mcp_apps)
// rewrite the [data-mcp-cmd] commands. A login equal to the server default
// and an empty/"all" glob stay off the url: a bare url is what the docs
// show, the params only when they change the view
// A query value of the generated MCP url: percent-encoded (the commands
// quote the url, so "&", "#", spaces and quotes must not appear raw) with
// the path glob characters "/" and ":" left readable
function mcpQueryValue(value) {
	return encodeURIComponent(value).replace(/%2F/g, '/').replace(/%3A/g, ':')
		.replace(/['!()]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

function updateMcpBuilder(builder) {
	const base = builder.getAttribute('data-mcp-base') || '';
	const defaultAuth = builder.getAttribute('data-mcp-default-auth') || '';
	const name = builder.getAttribute('data-mcp-name') || 'openrun';
	const login = builder.querySelector('[name=mcp_login]');
	const apps = builder.querySelector('[name=mcp_apps]');
	const params = [];
	if (login && login.value && login.value !== defaultAuth) {
		params.push('auth=' + mcpQueryValue(login.value));
	}
	if (apps) {
		const glob = apps.value.trim();
		if (glob && glob !== 'all') {
			params.push('apps=' + mcpQueryValue(glob));
		}
	}
	const url = params.length ? base + '?' + params.join('&') : base;
	const commands = {
		claude: 'claude mcp add --transport http ' + name + ' "' + url + '"',
		codex: 'codex mcp add ' + name + ' --url "' + url + '"',
		url: url,
	};
	builder.querySelectorAll('[data-mcp-cmd]').forEach((code) => {
		const key = code.getAttribute('data-mcp-cmd');
		if (commands[key] !== undefined) {
			code.textContent = commands[key];
		}
	});
}

// The node to rescan after a swap: the swap target, or the whole document
// when an outerHTML swap replaced it (ctx.target is then the detached old
// node and the new content would be missed). The scans are idempotent
function swapScope(event) {
	const target = event.detail.ctx?.target;
	return target && target.isConnected ? target : document;
}

// Run a scan over the document at page load and over the swapped content
// after every htmx swap. fn receives the node to scan
function onContent(fn) {
	document.addEventListener('DOMContentLoaded', () => fn(document));
	document.addEventListener('htmx:after:swap', (event) => fn(swapScope(event)));
}

function wireMcpBuilders(scope) {
	scope.querySelectorAll('[data-mcp-builder]:not([data-wired])').forEach((builder) => {
		builder.setAttribute('data-wired', 'true');
		builder.addEventListener('input', () => updateMcpBuilder(builder));
		builder.addEventListener('change', () => updateMcpBuilder(builder));
		updateMcpBuilder(builder);
	});
}
onContent(wireMcpBuilders);

// Table scroll wrappers (.overflow-x-auto around a table) clip tooltip
// bubbles at their top and bottom edge, because overflow-x:auto makes the
// box clip on both axes. A wrapper whose table fits does not need to scroll:
// mark it .ox-fit and accessibility.css drops the vertical clipping (from
// the tablet width up). A table wider than its wrapper keeps the scroll box.
// Re-measured after htmx swaps and on resize
function fitTableWrappers() {
	document.querySelectorAll('main .overflow-x-auto').forEach((wrap) => {
		const table = wrap.querySelector(':scope > table');
		if (!table) {
			return;
		}
		wrap.classList.toggle('ox-fit', table.offsetWidth <= wrap.clientWidth + 1);
	});
}
document.addEventListener('DOMContentLoaded', fitTableWrappers);
document.addEventListener('htmx:after:swap', () => requestAnimationFrame(fitTableWrappers));
window.addEventListener('resize', () => requestAnimationFrame(fitTableWrappers));

// Python/starlark syntax highlighting for the config and diff panes on the
// app detail Config/Compare tabs. The server renders plain text lines;
// highlight.js (loaded by the detail page for the files explorer) colors
// them line by line - export output never spans lines. Runs on page load
// and again after HTMX swaps (tab switches, compare select changes).
function highlightConfigPanes(scope) {
	if (!window.hljs) {
		return;
	}
	scope.querySelectorAll('.diff-code .diff-tx:not([data-hl])').forEach((el) => {
		el.setAttribute('data-hl', 'true');
		const text = el.textContent;
		if (text.trim() === '') {
			return;
		}
		el.innerHTML = window.hljs.highlight(text, { language: 'python', ignoreIllegals: true }).value;
	});
}
onContent(highlightConfigPanes);

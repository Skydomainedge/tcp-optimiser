const I18N = {
	source: {},
	translations: {},
	currentLang: 'en',
	preference: 'auto',
	_languageChangeBound: false,

	readPreference() {
		try {
			const value = localStorage.getItem('tcp_lang');
			return value === 'en' || value === 'zh' || value === 'auto' ? value : 'auto';
		} catch (_) { return 'auto'; }
	},

	detectLanguage() {
		let candidates = [];
		try { candidates = Array.isArray(navigator.languages) ? navigator.languages : []; } catch (_) {}
		try { if (navigator.language) candidates = [...candidates, navigator.language]; } catch (_) {}
		for (const raw of candidates) {
			const lang = String(raw).toLowerCase().replace(/_/g, '-');
			if (lang === 'zh' || lang.startsWith('zh-')) return 'zh';
			if (/^[a-z]{2,3}(?:-|$)/.test(lang)) return 'en';
		}
		return 'en';
	},

	async applyPreference() { await this.loadLang(this.preference === 'auto' ? this.detectLanguage() : this.preference); this.updateDocumentLanguage(); this.applyToDOM(); },

	updateDocumentLanguage() { document.documentElement.lang = this.currentLang === 'zh' ? 'zh-CN' : 'en'; },

	async loadSource() {
		try {
			const resp = await fetch('lang/source/string.json');
			if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
			this.source = await resp.json();
		} catch (e) {
			console.error('Failed to load i18n source:', e);
			this.source = {};
		}
	},

	async loadLang(lang) {
		if (lang === 'en' || !lang) {
			this.translations = {};
			this.currentLang = 'en';
			return;
		}
		try {
			const resp = await fetch(`lang/${lang}.json`);
			if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
			this.translations = await resp.json();
			this.currentLang = lang;
		} catch (e) {
			console.warn(`Failed to load lang "${lang}", falling back to English`);
			this.translations = {};
			this.currentLang = 'en';
		}
	},

	t(key, params) {
		let text = this.translations[key] || this.source[key] || key;
		if (params) {
			Object.entries(params).forEach(([k, v]) => {
				text = text.split(`{${k}}`).join(String(v));
			});
		}
		return text;
	},

	applyToDOM(root = document) {
		root.querySelectorAll('[data-i18n]').forEach(el => {
			const key = el.dataset.i18n;
			el.textContent = this.t(key);
		});
		root.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
			const key = el.dataset.i18nPlaceholder;
			el.placeholder = this.t(key);
		});
		root.querySelectorAll('[data-i18n-aria-label]').forEach(el => {
			el.setAttribute('aria-label', this.t(el.dataset.i18nAriaLabel));
		});
	},

	async init() {
		await this.loadSource();
		this.preference = this.readPreference();
		await this.applyPreference();
		if (!this._languageChangeBound) {
			this._languageChangeBound = true;
			if (typeof window !== 'undefined') window.addEventListener('languagechange', () => {
				if (this.preference === 'auto') this.applyPreference().then(() => document.dispatchEvent(new CustomEvent('i18n-changed')));
			});
		}
	},

	async switchTo(lang) {
		const next = lang === 'en' || lang === 'zh' ? lang : 'auto';
		this.preference = next;
		try { localStorage.setItem('tcp_lang', next); } catch (_) {}
		await this.applyPreference();
		document.dispatchEvent(new CustomEvent('i18n-changed'));
	}
};

export default I18N;

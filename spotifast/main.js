/* 404Lyrics - the view on Spotifast.
 *
 * Copyright (C) 2026 Christian Reitbauer-Rieger. Licensed under GPL-3.0 (see LICENSE).
 *
 * Spotifast has no web page: a plugin draws its view on a canvas. This file is
 * to Spotifast what index.js, src/ui.js and style.css are to the original
 * Spicetify app (not in this repository) - the same state, the same race rules
 * and the same look, painted instead of laid out. It draws the lyrics panel
 * (`frame.mode` "panel") and full screen lyrics ("fullscreen").
 *
 * Race safety: every load takes a token and an AbortController,
 * and results are dropped unless their token is still the current one.
 */
const LXApp = (() => {
	const INK = [243, 242, 247];
	const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
	const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${clamp(a, 0, 1)})`;
	const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
	const rgb = (hex) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) || 0);
	const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;
	const SYNC = { richsync: "word-synced", synced: "line-synced", unsynced: "unsynced" };
	const MESSAGES = {
		loading: ["Finding the words…", "Checking the lyric providers for this track.", "music"],
		none: ["No lyrics for this one", "None of the providers have lyrics for this track yet.", "music"],
		instrumental: ["Instrumental", "This track has no words — just enjoy it.", "music"],
		unsupported: ["Lyrics aren’t available here", "Podcasts, local files and ads don’t carry lyric data.", "alert"],
		idle: ["Nothing playing", "Play a song to see its lyrics.", "music"],
	};

	const state = {
		phase: "idle", // idle | loading | lyrics | none | instrumental | unsupported
		info: null,
		data: null,
		art: null,
		oldArt: null,
		artFade: 1,
		accent: rgb(LXColors.FALLBACK.accent),
		base: rgb(LXColors.FALLBACK.base),
		palette: LXColors.FALLBACK,
		translations: { map: {}, status: "idle" },
		share: null, // { selected, aspect, translated, note, scroll } while picking lines
	};

	let token = 0;
	let translateToken = 0;
	let lyricsAbort = new AbortController();
	let translateAbort = new AbortController();

	/* Forget what was measured whenever what is laid out changes. */
	let layout = null;
	const changed = () => {
		layout = null;
		spotifast.view.invalidate();
	};

	/* -------------------------------------------------------------- loading */

	function loadTrack() {
		const info = LXPlayer.info();
		const mine = ++token;
		lyricsAbort.abort();
		lyricsAbort = new AbortController();
		cancelTranslation();
		Object.assign(state, {
			info,
			data: null,
			share: null,
			translations: { map: {}, status: "idle" },
			phase: !info ? "idle" : info.kind === "track" ? "loading" : "unsupported",
		});
		column.reset();
		changed();
		if (!info) return;

		LXArt.load(info.image).then((art) => {
			if (mine !== token || art === state.art) return;
			Object.assign(state, { oldArt: state.art, art, artFade: 0 });
			changed();
		});
		LXColors.extract(info.uri, lyricsAbort.signal).then((palette) => {
			if (mine !== token) return;
			state.palette = palette;
			changed();
		});
		if (info.kind === "track") fetchLyrics(info, mine);
	}

	function refetch() {
		const { info } = state;
		if (!info || info.kind !== "track") return;
		lyricsAbort.abort();
		lyricsAbort = new AbortController();
		cancelTranslation();
		fetchLyrics(info, ++token);
	}

	async function fetchLyrics(info, mine) {
		const { signal } = lyricsAbort;
		const data = await LXProviders.fetchLyrics(info, signal, { karaoke: LXSettings.get("karaoke") });
		if (mine !== token) return;
		// The shared provider calls its host's lyrics Spotify's; here they can
		// come from any place Spotifast looks.
		if (data.provider === "Spotify") data.provider = "Spotifast";
		state.data = data;
		state.phase = ["none", "unsupported", "instrumental"].includes(data.kind) ? data.kind : "lyrics";
		state.share = null;
		column.reset();
		changed();
		if (state.phase === "lyrics") translate();
	}

	/* ---------------------------------------------------------- translation */

	function cancelTranslation() {
		translateToken++;
		translateAbort.abort();
		translateAbort = new AbortController();
	}

	async function translate() {
		cancelTranslation();
		const mine = translateToken;
		const { data, info } = state;
		const show = (translations) => {
			if (mine !== translateToken) return;
			state.translations = translations;
			changed();
		};
		if (state.phase !== "lyrics" || !LXSettings.get("translate-enabled")) return show({ map: {}, status: "idle" });
		show({ map: {}, status: "loading" });
		let painted = 0;
		const result = await LXTranslate.translateLines(data.lines, {
			trackId: info.id,
			target: LXSettings.get("translate-lang"),
			sourceHint: (data.language || "").toLowerCase().split(/[-_]/)[0],
			signal: translateAbort.signal,
			onProgress(map) {
				const now = performance.now();
				if (now - painted < 300) return;
				painted = now;
				show({ map, status: "loading" });
			},
		});
		show({ map: result.map, status: result.status });
	}

	/* ----------------------------------------------------------- the column */

	/* One laid-out line: its rows, and where each sung word sits in them. */
	function layLine(c, line, size, width) {
		const text = (line.text || "").trim() || "♪";
		c.font = `700 ${size}px sans-serif`;
		const rowHeight = size * 1.18;
		if (!line.words || !line.words.length || RTL.test(text)) {
			return { text, height: Math.max(rowHeight, c.measureText(text, width).height) };
		}
		// Spaces are measured apart: text layout may drop them at a row's end.
		const space = c.measureText("a a").width - c.measureText("aa").width;
		const rows = [];
		let row = null;
		let x = 0;
		line.words.forEach((word, index) => {
			const bare = word.text.trimEnd();
			const lead = bare.length - bare.trimStart().length;
			const spaces = word.text.length - bare.length;
			const wide = c.measureText(bare.trimStart()).width;
			const glued = row && row.words.length && !row.spaced && !lead;
			if (!row || (x + lead * space + wide > width && row.words.length && !glued)) {
				row = { words: [], spaced: true };
				rows.push(row);
				x = 0;
			} else x += lead * space;
			row.words.push({ index, text: bare.trimStart(), x, width: wide });
			row.spaced = spaces > 0;
			x += wide + spaces * space;
		});
		return { text, rows, rowHeight, height: rows.length * rowHeight };
	}

	function lay(c, size, width, gap) {
		const key = `${size}|${width}`;
		if (layout && layout.key === key) return layout;
		const { data, translations } = state;
		const small = size * 0.5;
		const lines = [];
		let y = 0;
		for (const line of data.lines) {
			const laid = layLine(c, line, size, width);
			const translated = translations.map[(line.text || "").trim()] || "";
			let height = laid.height;
			if (translated) {
				c.font = `500 ${small}px sans-serif`;
				laid.translated = translated;
				laid.translatedAt = height + size * 0.12;
				height = laid.translatedAt + c.measureText(translated, width).height;
			}
			lines.push(Object.assign(laid, { y, whole: height }));
			y += height + gap;
		}
		layout = { key, lines, height: y, size, small };
		return layout;
	}

	const column = {
		top: null, // where the column is, easing toward where it should be
		scroll: 0, // looking elsewhere by hand
		scrolledAt: -1e9,
		lit: [], // each line's own easing between quiet and sung
		word: { line: -1, index: -1, shown: 0 },
		reset() {
			this.top = null;
			this.scroll = 0;
			this.lit = [];
			this.word = { line: -1, index: -1, shown: 0 };
		},
	};

	/* How far the sung word is filled: straight off the playback clock, with a
	 * light low-pass that swallows jitter and lets real jumps through. */
	function wordFill(words, line, position, still) {
		const index = LXSync.activeWord(words, position);
		const target = LXSync.wordProgress(words, index, position);
		const word = column.word;
		if (word.line !== line || word.index !== index || still || Math.abs(target - word.shown) > 0.08) word.shown = target;
		else word.shown += (target - word.shown) * 0.35;
		word.line = line;
		word.index = index;
		return { index, shown: word.shown };
	}

	function drawWords(c, laid, words, fill, x, y, size, accent) {
		c.font = `700 ${size}px sans-serif`;
		c.textBaseline = "top";
		laid.rows.forEach((row, at) => {
			const top = y + at * laid.rowHeight;
			for (const word of row.words) {
				const done = word.index < fill.index;
				const sung = word.index === fill.index;
				c.fillStyle = done ? "#fff" : rgba(INK, sung ? 0.44 : 0.26);
				c.fillText(word.text, x + word.x, top);
				if (!sung || fill.shown <= 0) continue;
				// The edge is soft: three steps of the same word, each let in a
				// little further and a little fainter.
				const edge = Math.min(size * 0.3, word.width * 0.4);
				const end = word.width * fill.shown;
				for (const [reach, alpha] of [[0, 1], [0.5, 0.45], [1, 0.25]]) {
					c.save();
					c.beginPath();
					c.rect(x + word.x - 2, top - size * 0.2, Math.min(word.width, end + edge * reach * (1 - fill.shown)) + 2, laid.rowHeight + size * 0.3);
					c.clip();
					c.fillStyle = rgba(mix(accent, [255, 255, 255], 0.86), alpha);
					c.fillText(word.text, x + word.x, top);
					c.restore();
				}
			}
		});
	}

	function drawColumn(c, box, frame, dt) {
		const { data } = state;
		const focus = LXSettings.get("focus-mode");
		const synced = data.kind !== "unsynced";
		const panel = frame.mode === "panel";
		const still = frame.reducedMotion;
		const W = frame.width;
		let size = panel ? clamp(W * 0.062, 19, 27) : clamp(W * 0.036, 27, 50);
		if (focus && !panel) size = clamp(Math.min(W * 0.044, frame.height * 0.06), 28, 58);
		if (!synced) size = panel ? 17 : clamp(W * 0.02, 18, 24);
		size = Math.round(size);
		const laid = lay(c, size, box.width, size * (synced ? 0.68 : 0.8));
		const position = LXPlayer.progress();
		const active = synced ? LXSync.activeIndex(data.lines, position) : -1;
		const anchor = Math.max(0, active);

		// The sung line keeps to a reading line 42% down.
		let home = box.y + box.height * 0.1;
		if (synced) {
			const line = laid.lines[anchor];
			home = box.y + box.height * 0.42 - (line.y + line.whole / 2);
		}
		const away = performance.now() - column.scrolledAt < 3000;
		if (synced && !away) column.scroll = still ? 0 : column.scroll * Math.exp(-dt / 160);
		const lowest = Math.min(0, box.height * 0.8 - laid.height);
		if (!synced) column.scroll = clamp(column.scroll, lowest, 0);
		else column.scroll = clamp(column.scroll, box.y + box.height * 0.5 - laid.height - home, box.y + box.height * 0.5 - home);
		if (column.top === null || still || !synced) column.top = home;
		else column.top += (home - column.top) * (1 - Math.exp(-dt / 150));
		const top = column.top + column.scroll;
		let moving = Math.abs(home - column.top) > 0.3 || Math.abs(column.scroll) > 0.3;

		c.save();
		c.beginPath();
		c.rect(box.x - size, box.y, box.width + size * 3, box.height);
		c.clip();
		c.textAlign = "left";
		laid.lines.forEach((line, i) => {
			const away = synced ? Math.abs(i - anchor) : 0;
			const sung = synced && i === active;
			const was = column.lit[i] || 0;
			const lit = still ? Number(sung) : was + (Number(sung) - was) * (1 - Math.exp(-dt / 110));
			column.lit[i] = Math.abs(lit - Number(sung)) < 0.004 ? Number(sung) : lit;
			if (column.lit[i] !== Number(sung)) moving = true;

			const y = top + line.y;
			if (y > box.y + box.height || y + line.whole < box.y) return;
			const seekable = synced && data.lines[i].time > 0;
			const id = `line:${i}`;
			let quiet = synced ? Math.max(0.32, 1 - away * 0.13) : 0.82;
			if (focus && synced && !column.scroll) quiet = [1, 0.6, 0.28][away] || 0;
			if (frame.hovered === id) quiet = 1;
			// Toward the edges a line fades out before it would be cut.
			const middle = y + line.whole / 2;
			const spare = Math.min(y - box.y, box.y + box.height - y - line.whole);
			const edge = synced ? clamp(1 + spare / (size * 0.9), 0, 1) : 1;
			const alpha = Math.max(quiet * edge, column.lit[i]);
			if (alpha <= 0.01) return;

			const shrink = synced ? (focus ? 0.16 : 0.02) * Math.min(away, 3) : 0;
			const k = (1 - shrink) * (1 - column.lit[i]) + (focus ? 1.12 : 1.03) * column.lit[i];
			c.save();
			c.translate(box.x, middle);
			c.scale(k, k);
			c.translate(0, -line.whole / 2);
			c.globalAlpha = alpha;
			c.textBaseline = "top";
			const words = data.lines[i].words;
			if (line.rows && sung) {
				drawWords(c, line, words, wordFill(words, i, position, still), 0, 0, size, state.accent);
			} else if (line.rows) {
				c.font = `700 ${size}px sans-serif`;
				c.fillStyle = rgba(INK, 1);
				line.rows.forEach((row, at) => row.words.forEach((word) => c.fillText(word.text, word.x, at * line.rowHeight)));
			} else {
				c.font = `700 ${size}px sans-serif`;
				c.fillStyle = sung ? "#fff" : rgba(INK, 1);
				c.fillParagraph(line.text, 0, 0, box.width);
			}
			if (line.translated) {
				c.font = `500 ${laid.small}px sans-serif`;
				c.fillStyle = rgba(INK, sung ? 0.78 : 0.62);
				c.fillParagraph(line.translated, 0, line.translatedAt, box.width);
			}
			if (sung && seekable) {
				const wide = Math.min(box.width, size * 3.2);
				const under = line.whole + size * 0.16;
				c.fillStyle = rgba(INK, 0.16);
				c.fillRect(0, under, wide, 2);
				c.fillStyle = rgba(state.accent, 0.95);
				c.fillRect(0, under, wide * LXSync.lineProgress(data.lines, i, position), 2);
			}
			c.restore();
			if (seekable) {
				c.addHitRegion({ id, label: `Play from “${line.text}”`, x: box.x, y, width: box.width, height: line.whole });
			}
		});
		c.restore();
		return moving || away || (synced && LXPlayer.playing());
	}

	/* ----------------------------------------------------------- background */

	let drift = 0;

	function cover(c, image, x, y, w, h) {
		const k = Math.max(w / image.width, h / image.height);
		c.drawImage(image, x + (w - image.width * k) / 2, y + (h - image.height * k) / 2, image.width * k, image.height * k);
	}

	function drawBackground(c, frame, dt) {
		const { width: W, height: H } = frame;
		const style = LXSettings.get("bg-style");
		const speed = frame.reducedMotion ? 0 : LXSettings.ANIM_MULT[LXSettings.get("bg-anim")];
		const playing = LXPlayer.playing();
		if (playing) drift += dt * speed;
		const ease = frame.reducedMotion ? 1 : 1 - Math.exp(-dt / 300);
		state.accent = mix(state.accent, rgb(state.palette.accent), ease);
		state.base = mix(state.base, rgb(state.palette.base), ease);
		state.artFade = frame.reducedMotion ? 1 : Math.min(1, state.artFade + dt / 800);

		const { accent, base } = state;
		c.fillStyle = rgba(base, 1);
		c.fillRect(0, 0, W, H);
		const sway = [Math.sin(drift / 16500), Math.cos(drift / 21000)];
		if (style === "artwork") {
			c.save();
			c.filter = `blur(${LXSettings.bgBlurPx(LXSettings.get("bg-blur"))}px) saturate(1.3)`;
			const pad = Math.max(W, H) * 0.09;
			for (const [image, alpha] of [[state.oldArt, state.artFade < 1 ? 1 : 0], [state.art, state.artFade]]) {
				if (!image || alpha <= 0) continue;
				c.globalAlpha = alpha;
				cover(c, image, -pad + sway[0] * pad * 0.6, -pad + sway[1] * pad * 0.6, W + pad * 2, H + pad * 2);
			}
			c.restore();
		}
		if (style !== "solid") {
			const strong = style === "gradient" ? 0.46 : 0.16;
			const reach = Math.max(W, H);
			for (const [x, y, size, alpha] of [
				[0.14 + sway[0] * 0.05, 0.06, 0.7, strong],
				[0.9 - sway[1] * 0.05, 0.96, 0.75, strong * 0.6],
			]) {
				const glow = c.createRadialGradient(W * x, H * y, 0, W * x, H * y, reach * size);
				glow.addColorStop(0, rgba(accent, alpha));
				glow.addColorStop(1, rgba(accent, 0));
				c.fillStyle = glow;
				c.fillRect(0, 0, W, H);
			}
		}
		// The gradient carries its own dark; the scrim only finishes it.
		const dim = LXSettings.bgDim(LXSettings.get("bg-dim")) * (style === "artwork" ? 1 : 0.6);
		const scrim = c.createLinearGradient(0, 0, 0, H);
		scrim.addColorStop(0, `rgba(6,6,10,${dim})`);
		scrim.addColorStop(1, `rgba(6,6,10,${Math.min(0.92, dim + 0.12)})`);
		c.fillStyle = scrim;
		c.fillRect(0, 0, W, H);
		return state.artFade < 1 || (playing && speed > 0 && style !== "solid");
	}

	/* ----------------------------------------------------------- visualizer */

	/* The visualizer owns a canvas on Spicetify. Here it draws on a context of
	 * its own that lands in the same frame, and hears the music itself: there is
	 * no audio analysis to ask for, but there is a live spectrum. */
	const orb = (() => {
		const context = new CanvasRenderingContext2D();
		const area = { x: 0, y: 0, width: 1, height: 1 };
		const canvas = { width: 0, height: 0, getContext: () => context, getBoundingClientRect: () => area };
		const ear = { average: 0, bass: 0, beat: 0, at: -1e9, kick: -1e9, segment: 0, strength: 0 };
		let viz = null;
		let seen = {};

		/* Fills one reading from the spectrum: twelve bands, loudness, and beats
		 * wherever the low end jumps above its own average. */
		function listen(out, clock) {
			const spectrum = spotifast.audio.spectrum();
			if (!spectrum) return false;
			const used = Math.floor(spectrum.length * 0.8);
			let sum = 0;
			for (let band = 0; band < 12; band++) {
				const from = Math.floor((band * used) / 12);
				const to = Math.floor(((band + 1) * used) / 12);
				let value = 0;
				for (let i = from; i < to; i++) value += spectrum[i];
				value /= to - from;
				out.bands[band] = clamp(value * 1.15, 0, 1);
				sum += value;
			}
			const level = sum / 12;
			let bass = 0;
			for (let i = 0; i < 10; i++) bass += spectrum[i] / 10;
			const jump = bass - ear.bass;
			const loud = bass > ear.average * 1.12 && bass > 0.2;
			if (loud && jump > 0.02 && clock - ear.at > 240) {
				ear.beat++;
				ear.segment++;
				ear.at = clock;
				ear.strength = clamp(0.5 + jump * 3, 0, 1);
			}
			ear.average += (bass - ear.average) * 0.03;
			ear.bass += (bass - ear.bass) * 0.5;
			out.level = clamp(level * 1.4, 0, 1);
			out.beatIndex = ear.beat;
			out.pulse = Math.exp(-(clock - ear.at) / 190) * ear.strength;
			out.segIndex = ear.segment;
			out.onset = ear.strength;
			return true;
		}

		function draw(frame, box) {
			const resized = area.width !== box.width || area.height !== box.height;
			Object.assign(area, box);
			context.base = [1, 0, 0, 1, box.x, box.y];
			context.reset();
			if (!viz) {
				viz = LXVisualizer.create(canvas, { listen });
				seen = {};
			}
			const push = (key, value, apply) => {
				if (seen[key] === value) return;
				seen[key] = value;
				apply(value);
			};
			push("intensity", LXSettings.get("viz-intensity"), (v) => viz.setIntensity(LXSettings.VIZ_MULT[v]));
			push("pulse", LXSettings.get("viz-pulse"), viz.setPulseMode);
			push("palette", state.palette, viz.setPalette);
			push("art", state.info ? state.info.image : "", viz.setArt);
			push("reduced", frame.reducedMotion, viz.setReduced);
			if (resized) LXFrames.resized();
			// Drawing at rest is one more step: a frame here starts out empty.
			if (!LXFrames.pending()) viz.poke();
			LXFrames.run(performance.now());
			return LXFrames.pending();
		}

		return {
			draw,
			rest() {
				if (viz) viz.destroy();
				viz = null;
			},
		};
	})();

	/* ------------------------------------------------------------- controls */

	let pointer = null;
	let movedAt = 0;
	let shown = 1;

	function button(c, frame, id, icon, label, x, y, on, size = 38) {
		const hot = frame.hovered === id;
		c.beginPath();
		c.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
		c.fillStyle = on ? rgba(mix([18, 18, 24], state.accent, 0.4), 0.8) : hot ? "rgba(42,42,52,0.75)" : "rgba(18,18,24,0.55)";
		c.fill();
		c.strokeStyle = on ? rgba(state.accent, 0.6) : "rgba(255,255,255,0.14)";
		c.lineWidth = 1;
		c.stroke();
		c.fillStyle = "#fff";
		c.drawIcon(icon, x + size / 2, y + size / 2, size * 0.46);
		c.addHitRegion({ id, label, x, y, width: size, height: size });
	}

	function drawControls(c, frame, dt) {
		const focus = LXSettings.get("focus-mode");
		const hides = focus || LXSettings.get("autohide");
		const now = performance.now();
		const at = frame.pointer;
		if (at && (!pointer || at.x !== pointer.x || at.y !== pointer.y)) movedAt = now;
		pointer = at;
		const over = frame.hovered && frame.hovered.startsWith("do:");
		const wait = (focus ? 3200 : 2600) - (now - movedAt);
		const want = !hides || over || (at && wait > 0) ? 1 : 0;
		shown = frame.reducedMotion ? want : shown + (want - shown) * (1 - Math.exp(-dt / 110));
		if (Math.abs(shown - want) < 0.01) shown = want;
		if (want && hides && wait > 0) wake(wait + 20);
		if (shown > 0) {
			const translating = LXSettings.get("translate-enabled");
			const full = frame.mode === "fullscreen";
			const list = [
				["do:translate", "globe", translating ? "Turn translation off" : "Turn translation on", translating],
				["do:focus", "eye", focus ? "Exit Focus Mode" : "Focus Mode", focus],
				state.phase === "lyrics" && ["do:share", "share", "Share a lyric card", false],
				full && ["do:leave", "shrink", "Exit fullscreen", true],
				["do:settings", "settings", "Settings", false],
			].filter(Boolean);
			const size = full ? 38 : 32;
			const gap = full ? 8 : 6;
			let x = frame.width - (full ? clamp(frame.width * 0.03, 14, 32) : 8) - list.length * (size + gap) + gap;
			const y = full ? 16 : 8;
			c.save();
			c.globalAlpha = shown;
			for (const [id, icon, label, on] of list) {
				button(c, frame, id, icon, label, x, y, on, size);
				x += size + gap;
			}
			c.restore();
		}
		return shown !== want;
	}

	/* One repaint a while from now, for what changes with time alone. */
	let waking = 0;
	function wake(ms) {
		clearTimeout(waking);
		waking = setTimeout(() => spotifast.view.invalidate(), ms);
	}

	/* ---------------------------------------------------------- now playing */

	function fitted(c, text, width) {
		if (c.measureText(text).width <= width) return text;
		let cut = text;
		while (cut.length > 1 && c.measureText(cut + "…").width > width) cut = cut.slice(0, -1);
		return cut + "…";
	}

	function drawNowPlaying(c, frame, x) {
		const { info, art, data } = state;
		if (!info) return;
		const focus = LXSettings.get("focus-mode");
		const size = 58;
		const y = frame.height - size - clamp(frame.height * 0.04, 16, 38);
		c.save();
		c.globalAlpha = focus ? 0.4 * shown : 1;
		const shade = c.createRadialGradient(x + 60, y + size / 2, 0, x + 60, y + size / 2, 260);
		shade.addColorStop(0, "rgba(4,4,8,0.5)");
		shade.addColorStop(1, "rgba(4,4,8,0)");
		c.fillStyle = shade;
		c.fillRect(x - 200, y - 200, 520, size + 400);
		c.save();
		c.beginPath();
		c.roundRect(x, y, size, size, 8);
		c.fillStyle = rgba(mix(state.base, [255, 255, 255], 0.1), 1);
		c.fill();
		c.clip();
		if (art) cover(c, art, x, y, size, size);
		c.restore();
		const width = frame.width * 0.32;
		const left = x + size + 14;
		c.textBaseline = "top";
		c.font = "600 15px sans-serif";
		c.fillStyle = "#fff";
		c.fillText(fitted(c, info.title, width), left, y + 5);
		c.font = "400 13px sans-serif";
		c.fillStyle = rgba(INK, 0.7);
		c.fillText(fitted(c, info.artist, width), left, y + 25);
		if (data && data.provider) {
			const status = { loading: " · translating…", partial: " · some lines not translated", unavailable: " · translation unavailable" };
			c.font = "400 11px sans-serif";
			c.fillStyle = rgba(INK, 0.5);
			c.fillText(`${data.provider} · ${SYNC[data.kind] || data.kind}${status[state.translations.status] || ""}`, left, y + 43);
		}
		c.restore();
	}

	/* --------------------------------------------------------------- states */

	function drawState(c, frame, box) {
		const [title, body, icon] = MESSAGES[state.phase] || MESSAGES.none;
		const detail = state.phase === "unsupported" && state.info ? `“${state.info.title}” doesn’t carry lyric data.` : body;
		const width = Math.min(box.width, 420);
		const x = box.x + box.width / 2;
		const y = box.y + box.height * 0.42;
		const loading = state.phase === "loading";
		const beat = loading && !frame.reducedMotion ? 0.5 + 0.5 * Math.sin(performance.now() / 260) : 0.6;
		c.save();
		c.beginPath();
		c.arc(x, y - 44, 26 + (loading ? beat * 3 : 0), 0, Math.PI * 2);
		c.fillStyle = rgba(state.accent, 0.12 + beat * 0.12);
		c.fill();
		c.fillStyle = "#fff";
		c.drawIcon(icon, x, y - 44, 22);
		c.textBaseline = "top";
		c.textAlign = "center";
		c.font = "700 20px sans-serif";
		c.fillParagraph(title, x - width / 2, y, width);
		const under = c.measureText(title, width).height + 8;
		c.font = "400 14px sans-serif";
		c.fillStyle = rgba(INK, 0.7);
		c.fillParagraph(detail, x - width / 2, y + under, width);
		c.restore();
		return loading && !frame.reducedMotion;
	}

	/* ---------------------------------------------------------- share cards */

	const picks = () => state.data.lines.map((line, index) => ({ index, text: (line.text || "").trim() })).filter((line) => line.text);

	function openShare() {
		const items = picks();
		const active = LXSync.activeIndex(state.data.lines, LXPlayer.progress());
		const first = items.find((item) => item.index === active) || items[0];
		if (!first) return;
		state.share = { selected: [first.index], aspect: "square", translated: false, note: "", scroll: Math.max(0, items.indexOf(first) - 3) * 34 };
		changed();
	}

	function cardOptions() {
		const { share, translations, info, palette, art } = state;
		const byIndex = new Map(picks().map((item) => [item.index, item.text]));
		return {
			aspect: LXShareCard.ASPECTS[share.aspect],
			info,
			palette,
			img: art,
			items: share.selected.map((index) => {
				const text = byIndex.get(index);
				return { text, tr: share.translated ? translations.map[text] || "" : "" };
			}),
		};
	}

	function pick(index) {
		const { share } = state;
		share.note = "";
		if (share.selected.includes(index)) share.selected = share.selected.filter((held) => held !== index);
		else if (share.selected.length >= LXShareCard.MAX_LINES) share.note = `Up to ${LXShareCard.MAX_LINES} lines per card`;
		else share.selected = share.selected.concat(index).sort((a, b) => a - b);
	}

	async function exportCard(to) {
		const { share, info } = state;
		if (!share.selected.length) return;
		const options = cardOptions();
		const { w: width, h: height } = options.aspect;
		share.note = "Drawing…";
		changed();
		try {
			const made = await spotifast.ui.exportImage({
				width,
				height,
				to,
				name: `${info.title} - ${info.artist}`,
				draw: (context) => LXShareCard.draw({ getContext: () => context }, options, 1),
			});
			share.note = to === "copy" ? "Copied to clipboard" : `Saved to Downloads as ${made.file}`;
		} catch (error) {
			share.note = `Couldn’t export the image: ${error.message}`;
		}
		changed();
	}

	function pill(c, frame, id, label, x, y, on, primary) {
		c.font = "600 13px sans-serif";
		const width = c.measureText(label).width + 26;
		c.beginPath();
		c.roundRect(x, y, width, 32, 16);
		const hot = frame.hovered === id;
		c.fillStyle = primary ? rgba(mix(state.accent, [255, 255, 255], hot ? 0.25 : 0), 1) : on ? rgba(state.accent, 0.35) : `rgba(255,255,255,${hot ? 0.16 : 0.08})`;
		c.fill();
		c.fillStyle = primary ? "#0b0b10" : "#fff";
		c.textBaseline = "middle";
		c.fillText(label, x + 13, y + 16);
		c.addHitRegion({ id, label, x, y, width, height: 32 });
		return x + width + 8;
	}

	const shareScreen = new CanvasRenderingContext2D();

	function drawShare(c, frame) {
		const { share } = state;
		const { width: W, height: H } = frame;
		const tall = W < 640; // the panel: preview above, lines below
		const m = tall ? 12 : 40;
		c.fillStyle = "rgba(8,8,12,0.72)";
		c.fillRect(0, 0, W, H);

		const options = cardOptions();
		const room = tall ? [W - m * 2, H * 0.36] : [(W - m * 3) * 0.55, H - m * 2];
		const k = Math.min(room[0] / options.aspect.w, room[1] / options.aspect.h);
		const wide = options.aspect.w * k;
		const high = options.aspect.h * k;
		const px = m + (room[0] - wide) / 2;
		const py = m + (tall ? 0 : (room[1] - high) / 2);
		// The export's own drawing, on a context moved to where the preview is.
		c.save();
		c.beginPath();
		c.rect(px, py, wide, high);
		c.clip();
		shareScreen.base = [1, 0, 0, 1, px, py];
		shareScreen.reset();
		shareScreen.beginPath();
		shareScreen.rect(0, 0, wide, high);
		shareScreen.clip();
		LXShareCard.draw({ getContext: () => shareScreen }, options, k);
		c.restore();

		const x = tall ? m : m * 2 + room[0];
		const width = W - m - x;
		let y = tall ? py + high + 14 : m;
		c.textBaseline = "top";
		c.textAlign = "left";
		c.font = "700 19px sans-serif";
		c.fillStyle = "#fff";
		c.fillText("Share a lyric card", x, y);
		button(c, frame, "share:close", "x", "Close", W - m - 30, y - 4, false, 30);
		y += 28;
		c.font = "400 12px sans-serif";
		c.fillStyle = rgba(INK, 0.6);
		c.fillText(`Pick up to ${LXShareCard.MAX_LINES} lines · ${share.selected.length} selected`, x, y);
		y += 24;

		const bottom = H - m - 108;
		const items = picks();
		const row = 34;
		share.scroll = clamp(share.scroll, 0, Math.max(0, items.length * row - (bottom - y)));
		c.save();
		c.beginPath();
		c.rect(x, y, width, Math.max(0, bottom - y));
		c.clip();
		items.forEach((item, at) => {
			const top = y + at * row - share.scroll;
			if (top > bottom || top + row < y) return;
			const id = `share:line:${item.index}`;
			const on = share.selected.includes(item.index);
			if (on || frame.hovered === id) {
				c.beginPath();
				c.roundRect(x, top + 1, width, row - 2, 8);
				c.fillStyle = on ? rgba(state.accent, 0.26) : "rgba(255,255,255,0.07)";
				c.fill();
			}
			if (on) {
				c.fillStyle = "#fff";
				c.drawIcon("check", x + 16, top + row / 2, 14);
			}
			c.font = "500 13px sans-serif";
			c.textBaseline = "middle";
			c.fillStyle = rgba(INK, on ? 1 : 0.75);
			c.fillText(fitted(c, item.text, width - 44), x + 32, top + row / 2);
			c.addHitRegion({ id, label: item.text, x, y: top, width, height: row });
		});
		c.restore();

		y = bottom + 10;
		let at = x;
		for (const [key, aspect] of Object.entries(LXShareCard.ASPECTS)) at = pill(c, frame, `share:aspect:${key}`, aspect.label, at, y, key === share.aspect);
		if (Object.keys(state.translations.map).length) pill(c, frame, "share:translated", "Translation", at, y, share.translated);
		y += 40;
		if (share.selected.length) {
			at = pill(c, frame, "share:copy", "Copy image", x, y, false, true);
			pill(c, frame, "share:save", "Save PNG", at, y, false);
		}
		c.font = "400 12px sans-serif";
		c.textBaseline = "top";
		c.fillStyle = rgba(INK, 0.7);
		c.fillText(fitted(c, share.note, width), x, y + 40);
	}

	/* ------------------------------------------------------------ the frame */

	let last = 0;

	function draw(c, frame) {
		const now = performance.now();
		const dt = clamp(now - last, 0, 64);
		last = now;
		const { width: W, height: H } = frame;
		const full = frame.mode === "fullscreen";
		const visualizer = full && LXSettings.get("visualizer") && W >= 760 && !!state.info;

		let moving = drawBackground(c, frame, dt);
		// Picking lines for a card takes the view over, and its clicks.
		if (state.share && state.phase === "lyrics") {
			drawShare(c, frame);
			return moving;
		}
		if (visualizer) moving = orb.draw(frame, { x: W * 0.42, y: 0, width: W * 0.58, height: H }) || moving;
		else orb.rest();

		const inset = full ? clamp(W * 0.08, 20, 112) : 14;
		const top = full ? 24 : 44;
		const foot = full ? 110 : 12;
		const box = { x: inset, y: top, height: Math.max(40, H - top - foot) };
		box.width = Math.max(80, visualizer ? W * 0.5 - inset : Math.min(W - inset * 2, 832));
		if (state.phase === "lyrics") {
			moving = drawColumn(c, box, frame, dt) || moving;
		} else {
			if (!visualizer) box.width = W - inset * 2;
			moving = drawState(c, frame, box) || moving;
		}
		moving = drawControls(c, frame, dt) || moving;
		if (full) drawNowPlaying(c, frame, inset);
		return moving;
	}

	/* --------------------------------------------------------------- events */

	const toggle = (key) => LXSettings.set(key, !LXSettings.get(key));

	function click(id) {
		movedAt = performance.now();
		if (!id) return;
		const [kind, what, value] = id.split(":");
		const { share } = state;
		if (kind === "line" && !share) {
			const line = state.data && state.data.lines[Number(what)];
			if (!line) return;
			column.scroll = 0;
			column.scrolledAt = -1e9;
			LXPlayer.seek(line.time);
		} else if (kind === "do") {
			if (what === "translate") toggle("translate-enabled");
			if (what === "focus") toggle("focus-mode");
			if (what === "share") openShare();
			if (what === "leave") spotifast.ui.setFullscreen(false);
			if (what === "settings") spotifast.ui.openSettings();
		} else if (kind === "share" && share) {
			if (what === "close") state.share = null;
			if (what === "line") pick(Number(value));
			if (what === "aspect") share.aspect = value;
			if (what === "translated") share.translated = !share.translated;
			if (what === "copy" || what === "save") exportCard(what);
		}
		spotifast.view.invalidate();
	}

	spotifast.on("click", (event) => click(event.id));
	spotifast.on("scroll", ({ y }) => {
		if (state.share) state.share.scroll += y;
		else if (state.phase === "lyrics") {
			column.scroll -= y;
			column.scrolledAt = performance.now();
		}
		spotifast.view.invalidate();
	});
	spotifast.on("setting", ({ key }) => {
		if (key === "translate-enabled" || key === "translate-lang") translate();
		if (key === "karaoke") refetch();
		changed();
	});
	spotifast.on("action", ({ key }) => {
		if (key === "refetch") refetch();
		if (key === "clear-cache") {
			LXTranslate.clearCache();
			spotifast.ui.toast("Translation cache cleared");
			translate();
		}
	});
	LXPlayer.subscribe({
		onSong: loadTrack,
		onProgress: () => spotifast.view.invalidate(),
		onPlayPause: () => spotifast.view.invalidate(),
	});
	spotifast.view.onFrame(draw);

	return { state };
})();

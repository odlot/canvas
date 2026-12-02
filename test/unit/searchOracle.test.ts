import { describe, expect, it } from 'vitest';
import { fuzzyMatch } from '../../src/shared/search';

// Checks fuzzyMatch against a brute-force oracle: an independent, literal
// implementation of fzf's scoring rules, maximised over every alignment.

type Cls = 'white' | 'delim' | 'nonword' | 'lower' | 'upper' | 'number';
const cls = (ch: string | undefined): Cls =>
	ch === undefined || ch === ' '
		? 'white'
		: '/,:;|'.includes(ch)
			? 'delim'
			: /[a-z]/.test(ch)
				? 'lower'
				: /[A-Z]/.test(ch)
					? 'upper'
					: /[0-9]/.test(ch)
						? 'number'
						: 'nonword';
const word = (c: Cls): boolean => c === 'lower' || c === 'upper' || c === 'number';

function bonus(prev: Cls, c: Cls): number {
	if (word(c) && prev === 'white') return 10;
	if (word(c) && prev === 'delim') return 9;
	if (word(c) && prev === 'nonword') return 8;
	if ((prev === 'lower' && c === 'upper') || (prev !== 'number' && c === 'number')) return 7;
	if (c === 'nonword' || c === 'delim') return 8;
	if (c === 'white') return 10;
	return 0;
}

/** fzf's score of matching at exactly these positions. */
function reference(text: string, positions: number[]): number {
	let score = 0;
	let first = 0;
	positions.forEach((p, i) => {
		let b = bonus(cls(text[p - 1]), cls(text[p]));
		const consecutive = i > 0 && p === positions[i - 1] + 1;
		if (i > 0 && !consecutive) {
			score -= 3 + (p - positions[i - 1] - 2); // gap start, then extensions
		}
		if (!consecutive) {
			first = b;
		} else {
			if (b >= 8 && b > first) first = b;
			b = Math.max(b, first, 4);
		}
		score += 16 + (i === 0 ? b * 2 : b);
	});
	return score;
}

function* alignments(text: string, pattern: string, from = 0, acc: number[] = []): Generator<number[]> {
	if (acc.length === pattern.length) {
		yield acc;
		return;
	}
	for (let i = from; i < text.length; i++) {
		if (text[i].toLowerCase() === pattern[acc.length]) {
			yield* alignments(text, pattern, i + 1, [...acc, i]);
		}
	}
}

/** Deterministic pseudo-random strings over a small alphabet that exercises every character class. */
function* cases(count: number): Generator<[string, string]> {
	let seed = 7;
	const rnd = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
	const alphabet = 'aabbcAB1 /-_';
	for (let k = 0; k < count; k++) {
		const text = Array.from({ length: 4 + rnd(10) }, () => alphabet[rnd(alphabet.length)]).join('');
		const pattern = Array.from({ length: 1 + rnd(3) }, () => 'ab1'[rnd(3)]).join('');
		yield [text, pattern];
	}
}

describe('fuzzyMatch against a brute-force oracle', () => {
	it('reports a score that equals the score of the positions it reports', () => {
		for (const [text, pattern] of cases(3000)) {
			const m = fuzzyMatch(text, pattern, text.toLowerCase());
			if (m) {
				expect(m.score, `${JSON.stringify(text)} / ${pattern}`).toBe(reference(text, m.positions));
			}
		}
	});

	it('finds a match exactly when one exists, with the best possible score', () => {
		let matched = 0;
		for (const [text, pattern] of cases(3000)) {
			const all = [...alignments(text, pattern)];
			const m = fuzzyMatch(text, pattern, text.toLowerCase());
			expect(m === undefined, `${JSON.stringify(text)} / ${pattern}`).toBe(all.length === 0);
			if (m) {
				matched++;
				const best = Math.max(...all.map((a) => reference(text, a)));
				expect(m.score, `${JSON.stringify(text)} / ${pattern}`).toBe(best);
			}
		}
		expect(matched).toBeGreaterThan(1000); // the generator really exercises matching
	});
});

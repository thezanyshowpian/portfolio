// Reader names: what passes for the owner, and ordinary names that must be accepted. Calls the text rules directly.
import { expect, test } from '@playwright/test';
import { looksReserved, normalizeBody, normalizeName } from '../../src/server/comments-text.ts';

const refused = (name: string) => looksReserved(normalizeName(name));
const passing = (names: string[]) => names.filter((n) => !refused(n));
const blocked = (names: string[]) => names.filter(refused);

test('the owner name and labels are refused through spacing, punctuation and look-alikes', () => {
  expect(passing(['Adnan', 'A d n a n', 'Md. Adnan Khalid', 'Adnan_Khalid', 'Adnan ✓', 'Аdnаn', 'Ádnán', '𝐀𝐝𝐧𝐚𝐧', 'Ad\u3164min', 'Au\u0338thor', 'Verified ✔️ Author', 'Site 0wner', 'Аuthоr', 'Admın'])).toEqual([]);
});

test('ordinary Indian, Arabic and European names are accepted', () => {
  expect(
    blocked([
      'Priya Sharma', 'Rahul Verma', 'Aditya Raj', 'Ananya Iyer', 'Mohammed Faizan', 'Md Adil', 'Adnan Sami', 'Nadia Minkova', 'रमेश कुमार', 'প্রিয়া', 'தமிழ்',
      'محمد', 'عبد الرحمن', 'فاطمة الزهراء', 'Fatima Al-Zahra', "O'Brien", 'Jean-Luc Müller', 'Søren Kierkegaard', 'Łukasz Żółć', 'Ángel Núñez', 'Γιώργος', 'Дмитрий Иванов', 'Chad Miller', 'Admir Mehmedović',
    ]),
  ).toEqual([]);
});

test('a trailing mark or digit does not turn the owner name into a free one', () => {
  test.fail(true, 'BUG: ! | 1 @ $ are folded to letters before non-letters are dropped, so the whole-name match misses');
  expect(passing(['Md Adnan Khalid!', 'Adnan!', 'Adnan1', 'Adnan |', '@Adnan', '$Adnan'])).toEqual([]);
});

test('Greek capitals, small capitals and letters of other scripts do not imitate the owner', () => {
  test.fail(true, 'BUG: look-alike table misses these (Greek capital Nu and Eta are folded as their lower-case shapes)');
  expect(passing(['ADΝAN', 'AUTΗOR', 'ᴀᴅɴᴀɴ', 'ᴀᴜᴛʜᴏʀ', 'Ꭺdmin', 'ꓮꓒꓠꓮꓠ', '🅰🅳🅼🅸🅽'])).toEqual([]);
});

test('real names are not refused because a reserved word forms across or inside them', () => {
  test.fail(true, 'BUG: admin / owner / author are matched as substrings after spaces are removed');
  expect(blocked(['Ahmad Minhas', 'Muhammad Minhaj', 'Saad Minhas', 'Asad Minhas', 'Farhad Mindavi', 'Vlad Minin', 'Brown Eric', 'Crown Errol', 'Downer', 'Towner'])).toEqual([]);
});

test('a short comment cannot be made thousands of pixels tall with lines of spaces', () => {
  test.fail(true, 'WEAKNESS: only runs of bare newlines are collapsed; lines holding a space keep every break');
  expect(normalizeBody(`a${'\n '.repeat(900)}b`).split('\n').length).toBeLessThan(10);
});

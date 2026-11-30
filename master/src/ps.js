// Quoting values into the PowerShell scripts the agents run as SYSTEM.
//
// A PowerShell single-quoted string ends at any single-quote character, and PowerShell counts the typographic
// ones (‘ ’ ‚ ‛, U+2018–U+201B) as single quotes too. Doubling only the ASCII `'` would let a value such as
// `x’; Remove-Item …` close the string and run code, so every one of them is doubled (a doubled quote of
// any kind is a literal quote). NUL is dropped: PowerShell would cut the script there.

const QUOTES = /['‘’‚‛]/g;

/** `value` as a PowerShell single-quoted string literal. */
export function psq(value) {
  return `'${String(value ?? "").replace(/\0/g, "").replace(QUOTES, "$&$&")}'`;
}

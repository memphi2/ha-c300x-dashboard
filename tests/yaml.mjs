// Reads the small YAML subset of the app's files: nested maps, lists of
// scalars, quoted and plain scalars, comments. Enough to check them against
// the option table without a YAML library.

function scalar(text) {
  const value = text.trim();
  if (value.startsWith('"')) return JSON.parse(value);
  if (value.startsWith("'")) return value.slice(1, -1).replace(/''/g, "'");
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null" || value === "~" || value === "") return null;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  return value;
}

function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quote) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      if (i === 0 || /[\s:-]/.test(line[i - 1])) quote = char;
    } else if (char === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

export function parseYaml(text) {
  const lines = text.split("\n")
    .map((raw) => stripComment(raw).replace(/\s+$/, ""))
    .filter((line) => line.trim() !== "")
    .map((line) => ({ indent: line.length - line.trimStart().length, text: line.trim() }));
  let index = 0;

  function block(indent) {
    if (lines[index].text.startsWith("- ")) {
      const list = [];
      while (index < lines.length && lines[index].indent === indent && lines[index].text.startsWith("- ")) {
        list.push(scalar(lines[index].text.slice(2)));
        index += 1;
      }
      return list;
    }
    const map = {};
    while (index < lines.length && lines[index].indent === indent) {
      const { text } = lines[index];
      const colon = text.search(/:(\s|$)/);
      if (colon === -1) throw new Error(`line ${index + 1}: no key in "${text}"`);
      const key = scalar(text.slice(0, colon));
      const rest = text.slice(colon + 1).trim();
      index += 1;
      if (rest !== "") {
        map[key] = scalar(rest);
      } else if (index < lines.length && (lines[index].indent > indent || (lines[index].indent === indent && lines[index].text.startsWith("- ")))) {
        map[key] = block(lines[index].indent);
      } else {
        map[key] = null;
      }
    }
    return map;
  }

  return lines.length ? block(lines[0].indent) : {};
}

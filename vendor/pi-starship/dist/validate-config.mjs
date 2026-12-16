// src/config.ts
import { visibleWidth as visibleWidth2 } from "@earendil-works/pi-tui";
import { parse as parseToml } from "smol-toml";

// src/format/bounded-regex.ts
import { RE2JS } from "re2js";
var MAX_PATTERN = 512;
var MAX_VALUE = 4096;
var MAX_OUTPUT = 8192;
var CACHE_SIZE = 64;
var patterns = /* @__PURE__ */ new Map();
function compile(pattern) {
  const sourceLength = pattern.startsWith("^(?:") && pattern.endsWith(")$") ? pattern.length - 6 : pattern.length;
  if (sourceLength > MAX_PATTERN) return void 0;
  if (patterns.has(pattern)) return patterns.get(pattern) ?? void 0;
  let compiled;
  try {
    compiled = RE2JS.compile(pattern);
  } catch {
    compiled = null;
  }
  if (patterns.size >= CACHE_SIZE) {
    const oldest = patterns.keys().next().value;
    if (oldest !== void 0) patterns.delete(oldest);
  }
  patterns.set(pattern, compiled);
  return compiled ?? void 0;
}
function validPattern(pattern) {
  return pattern.length <= MAX_PATTERN && compile(pattern) !== void 0;
}
function replacePattern(pattern, value, replacement, all = false) {
  if (value.length > MAX_VALUE || replacement.length > MAX_VALUE) return void 0;
  const compiled = compile(pattern);
  if (!compiled) return void 0;
  const matcher = compiled.matcher(value);
  let result = "";
  let end = 0;
  while (matcher.find()) {
    result += value.slice(end, matcher.start());
    result += replacement.replace(/\$(?:\{([A-Za-z_0-9]+)\}|([A-Za-z_0-9]+)|(\$))/gu, (_, braced, plain, dollar) => {
      if (dollar) return "$";
      const field = braced ?? plain;
      try {
        return matcher.group(/^\d+$/u.test(field) ? Number(field) : field) ?? "";
      } catch {
        return "";
      }
    });
    if (result.length > MAX_OUTPUT) return void 0;
    end = matcher.end();
    if (!all) break;
  }
  result += value.slice(end);
  return result.length <= MAX_OUTPUT ? result : void 0;
}

// src/format/style.ts
import { backgroundAnsi, foregroundAnsi } from "@earendil-works/pi-tui";

// src/format/terminal-safety.ts
import { getCapabilities } from "@earendil-works/pi-tui";
import { sanitizeTerminalDocument } from "@narumitw/pi-tui-kit/terminal-document";
var PREFIX = "\x1B]8;;";
var BEL = "\x07";
var ST = "\x1B\\";
function isSingleLineText(value) {
  return !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);
}
function sanitizeFormatText(value) {
  let output = "";
  let offset = 0;
  let cursor = 0;
  while (cursor < value.length) {
    const start = value.indexOf(PREFIX, cursor);
    if (start < 0) break;
    const opening = findTerminator(value, start + PREFIX.length);
    if (!opening) break;
    const closing = findLinkEnd(value, opening.end);
    if (!closing) break;
    cursor = closing.end;
    const url = safeHyperlinkUrl(value.slice(start + PREFIX.length, opening.start));
    if (!url) continue;
    output += sanitizePlainText(value.slice(offset, start));
    const label = sanitizePlainText(value.slice(opening.end, closing.start));
    if (label) {
      const openTerminator = value.slice(opening.start, opening.end);
      const closeTerminator = value.slice(closing.start + PREFIX.length, closing.end);
      output += `${PREFIX}${url}${openTerminator}${label}${PREFIX}${closeTerminator}`;
    }
    offset = closing.end;
  }
  return output + sanitizePlainText(value.slice(offset));
}
function sanitizePlainText(value) {
  return sanitizeTerminalDocument(value).replace(/\t/gu, " ");
}
function terminatorEnd(value, start) {
  if (value.startsWith(BEL, start)) return start + BEL.length;
  if (value.startsWith(ST, start)) return start + ST.length;
  return void 0;
}
function findTerminator(value, start) {
  for (let index = start; index < value.length; index += 1) {
    const end = terminatorEnd(value, index);
    if (end !== void 0) return { start: index, end };
  }
  return void 0;
}
function findLinkEnd(value, start) {
  let index = value.indexOf(PREFIX, start);
  while (index >= 0) {
    const end = terminatorEnd(value, index + PREFIX.length);
    if (end !== void 0) return { start: index, end };
    index = value.indexOf(PREFIX, index + PREFIX.length);
  }
  return void 0;
}
function safeHyperlinkUrl(value) {
  if (value.length > 4096 || Array.from(value).some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code <= 31 || code >= 127 && code <= 159 || code >= 55296 && code <= 57343;
  }))
    return void 0;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:" || url.username || url.password) return void 0;
    const normalized = url.toString();
    return normalized.length <= 4096 ? normalized : void 0;
  } catch {
    return void 0;
  }
}

// src/format/theme-colors.ts
var THEME_ROLES = {
  accent: true,
  border: true,
  borderAccent: true,
  borderMuted: true,
  success: true,
  error: true,
  warning: true,
  muted: true,
  dim: true,
  text: true,
  thinkingText: true,
  scrollbarTrack: true,
  scrollbarThumb: true,
  selectedBg: true,
  searchMatchBg: true,
  searchMatchText: true,
  userMessageBg: true,
  userMessageText: true,
  customMessageBg: true,
  customMessageText: true,
  customMessageLabel: true,
  toolPendingBg: true,
  toolSuccessBg: true,
  toolErrorBg: true,
  toolTitle: true,
  toolOutput: true,
  mdHeading: true,
  mdLink: true,
  mdLinkUrl: true,
  mdCode: true,
  mdCodeBlock: true,
  mdCodeBlockBorder: true,
  mdQuote: true,
  mdQuoteBorder: true,
  mdHr: true,
  mdListBullet: true,
  toolDiffAdded: true,
  toolDiffRemoved: true,
  toolDiffContext: true,
  syntaxComment: true,
  syntaxKeyword: true,
  syntaxFunction: true,
  syntaxVariable: true,
  syntaxString: true,
  syntaxNumber: true,
  syntaxType: true,
  syntaxOperator: true,
  syntaxPunctuation: true,
  thinkingOff: true,
  thinkingMinimal: true,
  thinkingLow: true,
  thinkingMedium: true,
  thinkingHigh: true,
  thinkingXhigh: true,
  thinkingMax: true,
  bashMode: true
};
function isThemeRole(role) {
  return Object.hasOwn(THEME_ROLES, role);
}

// src/format/style.ts
function isFillChunk(chunk) {
  return "type" in chunk && chunk.type === "fill";
}
var NAMED_COLORS = /* @__PURE__ */ new Set([
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "purple",
  "cyan",
  "white",
  "bright-black",
  "bright-red",
  "bright-green",
  "bright-yellow",
  "bright-blue",
  "bright-purple",
  "bright-cyan",
  "bright-white"
]);
function isValidStyle(styleString, palette = {}) {
  return parseStyleResult(styleString, palette).valid;
}
function parseStyleResult(styleString, palette = {}) {
  const tokens = styleString.split(/\s+/u).filter(Boolean).map(normalizeStyleToken);
  if (tokens.some(({ token, foreground }) => foreground && token === "none")) {
    return { valid: true, style: void 0 };
  }
  const style = {};
  for (const { token, foreground } of tokens) {
    if (applyModifier(style, token)) continue;
    if (token === "prev_fg" || token === "prev_bg") {
      const source = token === "prev_fg" ? "foreground" : "background";
      if (foreground) style.foregroundPrevious = source;
      else style.backgroundPrevious = source;
      continue;
    }
    const color = parseColor(token, palette);
    if (!foreground && !color && !token.toLowerCase().startsWith("pi:")) {
      delete style.background;
      continue;
    }
    if (!color) return { valid: false, style: void 0 };
    if (foreground) style.foreground = color;
    else style.background = color;
  }
  return { valid: true, style };
}
function parseStyle(styleString, palette = {}) {
  return parseStyleResult(styleString, palette).style;
}
function normalizeStyleToken(rawToken) {
  if (/^fg:/iu.test(rawToken)) {
    return { token: normalizeColorToken(rawToken.replace(/^(?:fg:)+/iu, "")), foreground: true };
  }
  if (/^bg:/iu.test(rawToken)) {
    return { token: normalizeColorToken(rawToken.replace(/^(?:bg:)+/iu, "")), foreground: false };
  }
  return { token: normalizeColorToken(rawToken), foreground: true };
}
function normalizeColorToken(token) {
  return /^pi:/iu.test(token) ? `pi:${token.slice(3)}` : token.toLowerCase();
}
function applyModifier(style, token) {
  switch (token) {
    case "bold":
      style.bold = true;
      return true;
    case "italic":
      style.italic = true;
      return true;
    case "underline":
      style.underline = true;
      return true;
    case "dimmed":
      style.dimmed = true;
      return true;
    case "inverted":
      style.inverted = true;
      return true;
    case "blink":
      style.blink = true;
      return true;
    case "hidden":
      style.hidden = true;
      return true;
    case "strikethrough":
      style.strikethrough = true;
      return true;
    default:
      return false;
  }
}
function parseColor(token, palette = {}) {
  const paletteKey = token.toLowerCase();
  const paletteValue = Object.hasOwn(palette, paletteKey) ? palette[paletteKey] : void 0;
  if (paletteValue !== void 0) return parseColor(normalizeColorToken(paletteValue), {});
  token = normalizeColorToken(token);
  if (token.startsWith("pi:")) {
    const role = token.slice(3);
    return isThemeRole(role) ? { kind: "theme", role } : void 0;
  }
  if (NAMED_COLORS.has(token)) {
    return { kind: "named", name: token };
  }
  if (/^\d{1,3}$/u.test(token)) {
    const value = Number(token);
    return value <= 255 ? { kind: "fixed", value } : void 0;
  }
  const rgb = /^#([0-9a-f]{6})$/iu.exec(token);
  if (!rgb?.[1]) return void 0;
  return {
    kind: "rgb",
    red: Number.parseInt(rgb[1].slice(0, 2), 16),
    green: Number.parseInt(rgb[1].slice(2, 4), 16),
    blue: Number.parseInt(rgb[1].slice(4, 6), 16)
  };
}

// src/modules/git/status-templates.ts
import { sanitizeTerminalText } from "@narumitw/pi-tui-kit/terminal-text";

// src/format/formatter.ts
var FormatSyntaxError = class extends Error {
  offset;
  constructor(message, offset) {
    super(`${message} at offset ${offset}`);
    this.name = "FormatSyntaxError";
    this.offset = offset;
  }
};
var FUNCTIONAL = /* @__PURE__ */ new Set(["[", "]", "(", ")", "\\", "$"]);
function parseFormat(format) {
  const parser = new FormatParser(format);
  const nodes = parser.parseNodes();
  if (!parser.done()) throw new FormatSyntaxError("Unexpected character", parser.offset());
  return nodes;
}
var FormatParser = class {
  constructor(input) {
    this.input = input;
  }
  input;
  index = 0;
  offset() {
    return this.index;
  }
  done() {
    return this.index === this.input.length;
  }
  parseNodes(end) {
    const nodes = [];
    let text2 = "";
    const flushText = () => {
      if (!text2) return;
      nodes.push({ type: "text", value: text2 });
      text2 = "";
    };
    while (!this.done()) {
      const current = this.input[this.index];
      if (current === end) {
        flushText();
        this.index += 1;
        return nodes;
      }
      if (current === "\\") {
        const escaped = this.input[this.index + 1];
        if (!escaped || !FUNCTIONAL.has(escaped)) {
          throw new FormatSyntaxError("Invalid escape", this.index);
        }
        text2 += escaped;
        this.index += 2;
        continue;
      }
      if (current === "$") {
        flushText();
        nodes.push({ type: "variable", name: this.parseVariable() });
        continue;
      }
      if (current === "[") {
        flushText();
        this.index += 1;
        const children = this.parseNodes("]");
        if (this.input[this.index] !== "(") {
          throw new FormatSyntaxError("Text group requires a style", this.index);
        }
        this.index += 1;
        nodes.push({ type: "group", children, style: this.parseStyleNodes() });
        continue;
      }
      if (current === "(") {
        flushText();
        this.index += 1;
        nodes.push({ type: "conditional", children: this.parseNodes(")") });
        continue;
      }
      if (current === "]" || current === ")") {
        throw new FormatSyntaxError(`Unexpected ${current}`, this.index);
      }
      text2 += current;
      this.index += 1;
    }
    if (end) throw new FormatSyntaxError(`Missing ${end}`, this.index);
    flushText();
    return nodes;
  }
  parseVariable() {
    const start = this.index;
    this.index += 1;
    if (this.input[this.index] === "{") {
      this.index += 1;
      const nameStart = this.index;
      while (!this.done() && this.input[this.index] !== "}") {
        const current = this.input[this.index];
        if (!current || FUNCTIONAL.has(current) || current === "{") {
          throw new FormatSyntaxError("Invalid scoped variable", this.index);
        }
        this.index += 1;
      }
      if (this.done() || this.index === nameStart) {
        throw new FormatSyntaxError("Unclosed scoped variable", start);
      }
      const name = this.input.slice(nameStart, this.index);
      this.index += 1;
      return name;
    }
    const match = /^[A-Za-z_][A-Za-z0-9_]*/u.exec(this.input.slice(this.index));
    if (!match) throw new FormatSyntaxError("Invalid variable", start);
    this.index += match[0].length;
    return match[0];
  }
  parseStyleNodes() {
    const nodes = [];
    let text2 = "";
    const flushText = () => {
      if (!text2) return;
      nodes.push({ type: "text", value: text2 });
      text2 = "";
    };
    while (!this.done()) {
      const current = this.input[this.index];
      if (current === ")") {
        flushText();
        this.index += 1;
        return nodes;
      }
      if (current === "$") {
        flushText();
        nodes.push({ type: "variable", name: this.parseVariable() });
        continue;
      }
      if (current === "(" || current === "[" || current === "]" || current === "\\") {
        throw new FormatSyntaxError("Invalid style character", this.index);
      }
      text2 += current;
      this.index += 1;
    }
    throw new FormatSyntaxError("Missing )", this.index);
  }
};
function formatVariables(nodes) {
  const variables = /* @__PURE__ */ new Set();
  for (const node of nodes) {
    if (node.type === "variable") variables.add(node.name);
    else if (node.type === "group" || node.type === "conditional") {
      for (const variable of formatVariables(node.children)) variables.add(variable);
    }
  }
  return variables;
}
function styleVariables(nodes) {
  const variables = /* @__PURE__ */ new Set();
  for (const node of nodes) {
    if (node.type === "group") {
      for (const part of node.style) {
        if (part.type === "variable") variables.add(part.name);
      }
    }
    if (node.type === "group" || node.type === "conditional") {
      for (const variable of styleVariables(node.children)) variables.add(variable);
    }
  }
  return variables;
}
function formatStyleString(nodes, variables) {
  return nodes.map((part) => part.type === "text" ? part.value : ownValue(variables, part.name) ?? "").join("");
}
function renderFormat(nodes, options) {
  return renderNodes(nodes, options, void 0);
}
function renderNodes(nodes, options, inheritedStyle) {
  const chunks = [];
  for (const node of nodes) {
    switch (node.type) {
      case "text":
        chunks.push({ text: sanitizeFormatText(node.value), style: inheritedStyle });
        break;
      case "variable":
        chunks.push(...chunksForValue(ownValue(options.variables, node.name), inheritedStyle));
        break;
      case "conditional":
        if (conditionalVisible(node.children, options.variables)) {
          chunks.push(...renderNodes(node.children, options, inheritedStyle));
        }
        break;
      case "group": {
        const parsed = parseStyleResult(formatStyleString(node.style, options.styleVariables), options.palette);
        const style = parsed.valid ? parsed.style ?? {} : void 0;
        const rendered = renderNodes(node.children, options, style);
        if (node.children.length === 0) chunks.push({ text: "", style });
        else chunks.push(...rendered);
        break;
      }
    }
  }
  return chunks;
}
function ownValue(record2, key) {
  return record2 && Object.hasOwn(record2, key) ? record2[key] : void 0;
}
function chunksForValue(value, inheritedStyle) {
  if (value === void 0) return [];
  if (typeof value === "string") return [{ text: sanitizeFormatText(value), style: inheritedStyle }];
  return value.map(
    (chunk) => isFillChunk(chunk) ? {
      type: "fill",
      pattern: chunk.pattern.map((part) => ({
        ...part,
        text: sanitizeFormatText(part.text),
        style: part.style ?? inheritedStyle
      }))
    } : { ...chunk, text: sanitizeFormatText(chunk.text), style: chunk.style ?? inheritedStyle }
  );
}
function conditionalVisible(nodes, variables) {
  for (const variable of formatVariables(nodes)) {
    const value = ownValue(variables, variable);
    if (typeof value === "string" ? sanitizeFormatText(value).length > 0 : value?.some((chunk) => isFillChunk(chunk) || sanitizeFormatText(chunk.text).length > 0)) {
      return true;
    }
  }
  return false;
}

// src/modules/git/status-templates.ts
var MAX_TEMPLATE_LENGTH = 4096;
var MAX_TEMPLATE_DEPTH = 16;
function renderStatusTemplate(template, variables, palette) {
  const nodes = parseStatusTemplate(template, Object.keys(variables));
  return nodes ? renderFormat(nodes, { variables, palette }).filter(
    (chunk) => !isFillChunk(chunk) && chunk.text.length > 0
  ) : [];
}
function validStatusTemplate(template, variables) {
  return parseStatusTemplate(template, variables) !== void 0;
}
function parseStatusTemplate(template, variables) {
  if (template.length > MAX_TEMPLATE_LENGTH) return void 0;
  const safe = sanitizeTerminalText(template);
  let depth = 0;
  for (let index = 0; index < safe.length; index += 1) {
    const character = safe[index];
    if (character === "\\") {
      index += 1;
    } else if (character === "[" || character === "(") {
      if (++depth > MAX_TEMPLATE_DEPTH) return void 0;
    } else if (character === "]" || character === ")") {
      depth -= 1;
    }
  }
  try {
    const nodes = parseFormat(safe);
    if ([...formatVariables(nodes)].some((variable) => !variables.includes(variable))) return void 0;
    if (styleVariables(nodes).size > 0) return void 0;
    return nodes;
  } catch {
    return void 0;
  }
}
function joinStatusTemplates(values) {
  const result = [];
  for (const value of values) {
    if (value.length === 0) continue;
    if (result.length > 0) result.push({ text: " " });
    result.push(...value);
  }
  return result;
}

// src/config/module-options.ts
var invalid = (expected) => ({ ok: false, message: `Expected ${expected}; using the default value` });
var record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var text = (value, max = 4096) => typeof value === "string" && value.length <= max;
function normalizeModuleOption(value, schema, palette = {}) {
  switch (schema.kind) {
    case "string": {
      if (typeof value !== "string" || schema.allowEmpty === false && value.length === 0) return invalid("a string");
      if (schema.templateVariables && !validStatusTemplate(value, schema.templateVariables)) {
        return invalid("a bounded template with only the documented variables");
      }
      return { ok: true, value };
    }
    case "string-enum":
      return typeof value === "string" && schema.values.includes(value) ? { ok: true, value } : invalid(`one of: ${schema.values.join(", ")}`);
    case "boolean":
      return typeof value === "boolean" ? { ok: true, value } : invalid("boolean");
    case "integer":
    case "number":
      return typeof value === "number" && Number.isFinite(value) && (schema.kind !== "integer" || Number.isInteger(value)) && value >= schema.minimum && value <= schema.maximum ? { ok: true, value } : invalid(`${schema.kind} from ${schema.minimum} through ${schema.maximum}`);
    case "string-array":
      return Array.isArray(value) && value.every(
        (item) => typeof item === "string" && item.length > 0 && (schema.allowNegative || !item.startsWith("!"))
      ) ? { ok: true, value: [...value] } : invalid("an array of valid strings");
    case "string-map":
      return stringMap(value);
    case "command-alternatives": {
      if (typeof value === "string") value = [value];
      const argument = (item) => text(item, 1024) && item.length > 0 && ![...item].some((character) => {
        const code = character.codePointAt(0) ?? 0;
        return code < 32 || code >= 127 && code <= 159;
      });
      if (!Array.isArray(value) || value.length > 16 || !value.every(
        (item) => argument(item) || Array.isArray(item) && item.length > 0 && item.length <= 16 && item.every(argument)
      ))
        return invalid("at most 16 command names or argv arrays without terminal controls");
      return { ok: true, value: structuredClone(value) };
    }
    case "context-rules": {
      if (!Array.isArray(value) || value.length > 64) return invalid("at most 64 context rules");
      const keys = /* @__PURE__ */ new Set(["context_pattern", "user_pattern", "symbol", "style", "context_alias", "user_alias"]);
      for (const rule of value) {
        if (!record(rule) || !text(rule.context_pattern, 512) || !validPattern(rule.context_pattern) || Object.entries(rule).some(
          ([key, item]) => !keys.has(key) || !text(item) || (key === "context_pattern" || key === "user_pattern") && (!text(item, 512) || !validPattern(item)) || key === "style" && !isValidStyle(item, palette)
        ))
          return invalid("context rules with valid bounded patterns, strings, and styles");
      }
      return { ok: true, value: structuredClone(value) };
    }
    case "substitutions": {
      if (!Array.isArray(value)) return stringMap(value);
      if (value.length > 64) return invalid("at most 64 substitutions");
      for (const substitution of value) {
        if (!record(substitution) || !text(substitution.from, 512) || !text(substitution.to) || Object.keys(substitution).some((key) => key !== "from" && key !== "to" && key !== "regex") || substitution.regex !== void 0 && typeof substitution.regex !== "boolean" || substitution.regex === true && !validPattern(substitution.from))
          return invalid("bounded from/to substitutions with an optional regex boolean");
      }
      return { ok: true, value: structuredClone(value) };
    }
  }
}
function stringMap(value) {
  if (!record(value) || Object.values(value).some((item) => typeof item !== "string"))
    return invalid("a table of strings");
  return { ok: true, value: Object.fromEntries(Object.entries(value)) };
}

// src/modules/activity.ts
import { sliceByColumn, visibleWidth } from "@earendil-works/pi-tui";
import { sanitizeTerminalText as sanitizeTerminalText2 } from "@narumitw/pi-tui-kit/terminal-text";

// src/modules/types.ts
function defineModule(definition) {
  return definition;
}

// src/modules/activity.ts
var MAX_UI_PROMPT_TITLE_CODE_POINTS = 256;
var MAX_UI_PROMPT_TITLE_WIDTH = 40;
var EMPTY_PROMPT_VALUES = { kind: "", title: "" };
function boundUIPromptTitleLength(title) {
  let end = 0;
  let ellipsisEnd = 0;
  let codePoints = 0;
  while (end < title.length && codePoints < MAX_UI_PROMPT_TITLE_CODE_POINTS) {
    const codePoint = title.codePointAt(end) ?? 0;
    end += codePoint > 65535 ? 2 : 1;
    codePoints += 1;
    if (codePoints < MAX_UI_PROMPT_TITLE_CODE_POINTS) ellipsisEnd = end;
  }
  return end < title.length ? `${title.slice(0, ellipsisEnd)}\u2026` : title;
}
function formatUIPromptTitle(title) {
  const safeTitle = title ? sanitizeTerminalText2(title).trim() : "";
  const boundedTitle = boundUIPromptTitleLength(safeTitle);
  if (visibleWidth(boundedTitle) <= MAX_UI_PROMPT_TITLE_WIDTH) return boundedTitle;
  return `${sliceByColumn(boundedTitle, 0, MAX_UI_PROMPT_TITLE_WIDTH - 1, true)}\u2026`;
}
var activityModule = defineModule({
  name: "activity",
  variables: ["symbol", "state", "tool", "count", "kind", "title", "text"],
  defaults: {
    format: "[ $text ]($style)",
    symbol: "\u2699\uFE0F",
    style: "bold yellow",
    disabled: false
  },
  values: ({ runtime, symbol }) => {
    if (runtime.uiPrompt) {
      const title = formatUIPromptTitle(runtime.uiPrompt.title);
      const waiting = `waiting for ${runtime.uiPrompt.kind}${title ? ` \xB7 ${title}` : ""}`;
      return {
        state: "waiting",
        tool: "",
        count: "0",
        kind: runtime.uiPrompt.kind,
        title,
        text: `${symbol} ${waiting}`
      };
    }
    const active = [...runtime.activeTools.entries()];
    if (active.length > 0) {
      const [rawTool = "tool", count = 1] = active[0] ?? [];
      const tool = sanitizeTerminalText2(rawTool);
      const suffix = count > 1 ? `\xD7${count}` : "";
      const more = active.length > 1 ? `+${active.length - 1}` : "";
      return {
        state: "active",
        tool,
        count: `${count}`,
        ...EMPTY_PROMPT_VALUES,
        text: `${symbol} ${tool}${suffix}${more}`
      };
    }
    if (runtime.isStreaming) {
      return {
        state: "thinking",
        tool: "",
        count: "0",
        ...EMPTY_PROMPT_VALUES,
        text: `${symbol} thinking`
      };
    }
    if (runtime.lastCompletedTool) {
      const tool = sanitizeTerminalText2(runtime.lastCompletedTool);
      return {
        state: "completed",
        tool,
        count: "0",
        ...EMPTY_PROMPT_VALUES,
        text: `${symbol} completed ${tool}`
      };
    }
    return {
      state: "idle",
      tool: "",
      count: "0",
      ...EMPTY_PROMPT_VALUES,
      text: `${symbol} idle`
    };
  }
});

// src/modules/brand.ts
var brandModule = defineModule({
  name: "brand",
  variables: ["symbol"],
  defaults: {
    format: "[ $symbol ]($style)",
    symbol: "\u03C0",
    style: "bold white",
    disabled: false
  },
  values: () => ({})
});

// src/modules/helpers.ts
function formatCount(value) {
  if (value < 1e3) return `${value}`;
  if (value < 1e6) return `${(value / 1e3).toFixed(value < 1e4 ? 1 : 0)}k`;
  return `${(value / 1e6).toFixed(1)}m`;
}

// src/modules/cache.ts
var cacheModule = defineModule({
  name: "cache",
  variables: ["symbol", "rate", "read", "write"],
  defaults: {
    format: "[$symbol (CH$rate )]($style)",
    symbol: "\u{1F4E6}",
    style: "bold green",
    disabled: true
  },
  values: ({ runtime }) => {
    const { cacheRead, cacheWrite, latestCacheHitRate } = runtime.tokenTotals;
    if (cacheRead === 0 && cacheWrite === 0) return void 0;
    const rate = latestCacheHitRate === void 0 ? "" : `${latestCacheHitRate.toFixed(1)}%`;
    return {
      rate,
      read: cacheRead > 0 ? formatCount(cacheRead) : "",
      write: cacheWrite > 0 ? formatCount(cacheWrite) : ""
    };
  }
});

// src/modules/workspace-helpers.ts
function workspaceModuleValues(name, context) {
  const values = context.runtime.workspace?.modules[name];
  if (!values) return void 0;
  return { ...values };
}

// src/modules/cloud.ts
function cloudModule(definition) {
  return defineModule({
    name: definition.name,
    variables: ["symbol", ...definition.variables],
    defaults: {
      format: definition.format,
      symbol: definition.symbol,
      style: definition.style,
      disabled: false
    },
    options: definition.options,
    values: (context) => workspaceModuleValues(definition.name, context)
  });
}
var awsModule = cloudModule({
  name: "aws",
  variables: ["profile", "region"],
  format: "on [$symbol($profile )(\\($region\\) )]($style)",
  symbol: "\u2601\uFE0F  ",
  style: "bold yellow",
  options: {
    profile_aliases: { kind: "string-map", default: {} },
    region_aliases: { kind: "string-map", default: {} }
  }
});
var gcloudModule = cloudModule({
  name: "gcloud",
  variables: ["active", "account", "domain", "project", "region"],
  format: "on [$symbol$project]($style) ",
  symbol: "\u2601\uFE0F  ",
  style: "bold blue",
  options: {
    project_aliases: { kind: "string-map", default: {} },
    region_aliases: { kind: "string-map", default: {} },
    detect_env_vars: { kind: "string-array", default: [], allowNegative: true }
  }
});
var azureModule = cloudModule({
  name: "azure",
  variables: ["subscription", "username"],
  format: "on [$symbol$subscription]($style) ",
  symbol: "\u{F0805} ",
  style: "blue bold",
  options: {
    subscription_aliases: { kind: "string-map", default: {} },
    show_username: { kind: "boolean", default: false }
  }
});
var openstackModule = cloudModule({
  name: "openstack",
  variables: ["cloud", "project"],
  format: "on [$symbol$cloud( \\($project\\))]($style) ",
  symbol: "\u2601\uFE0F  ",
  style: "bold yellow",
  options: {
    cloud_aliases: { kind: "string-map", default: {} },
    project_aliases: { kind: "string-map", default: {} }
  }
});
var cloudModules = [awsModule, gcloudModule, azureModule, openstackModule];

// src/modules/display.ts
function resolveDisplayStyle(display, value) {
  if (value === null || value === void 0 || !Number.isFinite(value)) return void 0;
  let selected;
  for (const entry of display) {
    if (entry.threshold > value) continue;
    if (!selected || entry.threshold >= selected.threshold) selected = entry;
  }
  return selected && !selected.hidden ? selected.style : void 0;
}

// src/modules/context.ts
var contextModule = defineModule({
  name: "context",
  variables: ["symbol", "percentage", "tokens", "window"],
  defaults: {
    format: "[$symbol ctx $percentage ]($style)",
    symbol: "\u{1FA9F}",
    style: "none",
    disabled: false
  },
  displayDefaults: [
    { threshold: 0, style: "bold green", hidden: true },
    { threshold: 30, style: "bold green", hidden: false },
    { threshold: 60, style: "bold yellow", hidden: false },
    { threshold: 80, style: "bold red", hidden: false }
  ],
  styleVariables: ["style"],
  resolveStyleVariables: ({ runtime, display }) => {
    const style = resolveDisplayStyle(display, runtime.contextUsage?.percent);
    return style === void 0 ? void 0 : { style };
  },
  values: ({ runtime }) => {
    const percent = runtime.contextUsage?.percent;
    return {
      percentage: percent === null || percent === void 0 ? "?" : `${percent.toFixed(1)}%`,
      tokens: formatCount(runtime.contextUsage?.tokens ?? 0),
      window: formatCount(runtime.contextUsage?.contextWindow ?? 0)
    };
  }
});

// src/modules/cost.ts
var costModule = defineModule({
  name: "cost",
  variables: ["symbol", "cost", "subscription", "source"],
  defaults: {
    format: "[ $symbol \\$$cost( $subscription) ]($style)",
    symbol: "\u{1F4B8}",
    style: "none",
    disabled: false
  },
  displayDefaults: [
    { threshold: 0, style: "bold green", hidden: true },
    { threshold: 1, style: "bold yellow", hidden: false },
    { threshold: 5, style: "bold red", hidden: false }
  ],
  styleVariables: ["style"],
  resolveStyleVariables: ({ runtime, display }) => {
    const style = resolveDisplayStyle(display, runtime.tokenTotals.cost);
    return style === void 0 ? void 0 : { style };
  },
  values: ({ runtime }) => ({
    cost: formatCost(runtime.tokenTotals.cost),
    source: runtime.tokenTotals.costTotalFromProvider === true ? "provider" : "unconfirmed",
    subscription: runtime.usingSubscription ? "(sub)" : ""
  })
});
function formatCost(value) {
  return value.toFixed(value >= 1 ? 2 : 3);
}

// src/modules/deployment.ts
var directDetection = {
  detect_files: { kind: "string-array", default: [] },
  detect_extensions: { kind: "string-array", default: [] },
  detect_folders: { kind: "string-array", default: [] }
};
var dockerContextModule = defineModule({
  name: "docker_context",
  variables: ["symbol", "context"],
  defaults: {
    format: "via [$symbol$context]($style) ",
    symbol: "\uF308 ",
    style: "blue bold",
    disabled: false
  },
  options: {
    ...directDetection,
    only_with_files: { kind: "boolean", default: false }
  },
  values: (context) => workspaceModuleValues("docker_context", context)
});
var kubernetesModule = defineModule({
  name: "kubernetes",
  variables: ["symbol", "context", "namespace", "cluster", "user"],
  defaults: {
    format: "on [$symbol$context( \\($namespace\\))]($style) ",
    symbol: "\u2638 ",
    style: "cyan bold",
    disabled: false
  },
  resolveStyleVariables: ({ runtime, style }) => ({
    style: runtime.workspace?.styleSelectors?.kubernetes ?? style
  }),
  options: {
    detect_files: { kind: "string-array", default: [], allowNegative: true },
    detect_extensions: { kind: "string-array", default: [], allowNegative: true },
    detect_folders: { kind: "string-array", default: [], allowNegative: true },
    detect_env_vars: { kind: "string-array", default: [], allowNegative: true },
    contexts: { kind: "context-rules", default: [] },
    context_aliases: { kind: "string-map", default: {} },
    namespace_aliases: { kind: "string-map", default: {} },
    cluster_aliases: { kind: "string-map", default: {} },
    user_aliases: { kind: "string-map", default: {} },
    max_config_files: { kind: "integer", default: 8, minimum: 1, maximum: 32 }
  },
  values: (context) => workspaceModuleValues("kubernetes", context)
});
var terraformModule = defineModule({
  name: "terraform",
  variables: ["symbol", "workspace", "version"],
  defaults: {
    format: "via [$symbol$workspace]($style) ",
    symbol: "\u{1F4A0} ",
    style: "bold 105",
    disabled: false
  },
  options: {
    ...directDetection,
    version_format: { kind: "string", default: "v$raw" }
  },
  values: (context) => workspaceModuleValues("terraform", context)
});
var deploymentModules = [dockerContextModule, kubernetesModule, terraformModule];

// src/modules/truncation.ts
import { sep } from "node:path";
var graphemeSegmenter = new Intl.Segmenter(void 0, { granularity: "grapheme" });
function graphemes(value) {
  return [...graphemeSegmenter.segment(value)].map(({ segment }) => segment);
}
function firstGrapheme(value) {
  return graphemes(value)[0] ?? "";
}
function truncateLeadingGraphemes(value, length, symbol) {
  if (length <= 0) return value;
  const parts = graphemes(value);
  if (parts.length <= length) return value;
  return `${parts.slice(0, length).join("")}${firstGrapheme(symbol)}`;
}
function toSlashPath(value) {
  return sep === "\\" ? value.replaceAll("\\", "/") : value;
}
function truncatePathComponents(value, length) {
  if (length <= 0) return { value, truncated: false };
  const normalized = toSlashPath(value);
  const components = normalized.split("/").filter((component) => component.length > 0);
  if (components.length <= length) return { value: normalized, truncated: false };
  return { value: components.slice(-length).join("/"), truncated: true };
}
function useNativePathSeparator(value) {
  return sep === "/" ? value : value.replaceAll("/", sep);
}

// src/modules/development.ts
function developmentModule(definition) {
  return defineModule({
    name: definition.name,
    variables: ["symbol", ...definition.variables],
    defaults: {
      format: definition.format,
      symbol: definition.symbol,
      style: definition.style,
      disabled: false
    },
    options: definition.options,
    values: (context) => workspaceModuleValues(definition.name, context)
  });
}
var directDetection2 = {
  detect_files: { kind: "string-array", default: [] },
  detect_extensions: { kind: "string-array", default: [] },
  detect_folders: { kind: "string-array", default: [] }
};
var miseModule = developmentModule({
  name: "mise",
  variables: ["health"],
  format: "via [$symbol$health]($style) ",
  symbol: "mise ",
  style: "bold purple",
  options: {
    ...directDetection2,
    healthy_symbol: { kind: "string", default: "healthy" },
    unhealthy_symbol: { kind: "string", default: "issues" }
  }
});
var direnvModule = developmentModule({
  name: "direnv",
  variables: ["rc_path", "allowed", "loaded"],
  format: "[$symbol$loaded]($style) ",
  symbol: "direnv ",
  style: "bold bright-yellow",
  options: {
    ...directDetection2,
    detect_env_vars: { kind: "string-array", default: [], allowNegative: true },
    allowed_msg: { kind: "string", default: "allowed" },
    not_allowed_msg: { kind: "string", default: "not allowed" },
    denied_msg: { kind: "string", default: "denied" },
    loaded_msg: { kind: "string", default: "loaded" },
    unloaded_msg: { kind: "string", default: "not loaded" }
  }
});
var condaModule = defineModule({
  name: "conda",
  variables: ["symbol", "environment"],
  defaults: {
    format: "via [$symbol$environment]($style) ",
    symbol: "\u{1F152} ",
    style: "green bold",
    disabled: false
  },
  options: {
    ignore_base: { kind: "boolean", default: true },
    detect_env_vars: { kind: "string-array", default: [], allowNegative: true },
    truncation_length: { kind: "integer", default: 1, minimum: 0, maximum: 1e6 }
  },
  values: (context) => {
    const values = workspaceModuleValues("conda", context);
    const environment = values?.environment;
    if (!environment) return void 0;
    const length = typeof context.options.truncation_length === "number" ? context.options.truncation_length : 1;
    return {
      environment: truncatePathComponents(environment, length).value
    };
  }
});
var pixiModule = developmentModule({
  name: "pixi",
  variables: ["version", "environment", "project_name"],
  format: "via [$symbol$environment]($style) ",
  symbol: "\u{1F9DA} ",
  style: "yellow bold",
  options: {
    ...directDetection2,
    version_format: { kind: "string", default: "v$raw" },
    show_default_environment: { kind: "boolean", default: false }
  }
});
var nixShellModule = developmentModule({
  name: "nix_shell",
  variables: ["state", "name", "level"],
  format: "via [$symbol$state( \\($name\\))]($style) ",
  symbol: "\uF313 ",
  style: "bold blue",
  // No unknown_msg: unknown shells require unsupported heuristic discovery from PATH.
  options: {
    pure_msg: { kind: "string", default: "pure" },
    impure_msg: { kind: "string", default: "impure" }
  }
});
var guixShellModule = developmentModule({
  name: "guix_shell",
  variables: ["state"],
  format: "via [$symbol]($style) ",
  symbol: "\u{1F403} ",
  style: "yellow bold"
});
var developmentModules = [
  miseModule,
  direnvModule,
  condaModule,
  pixiModule,
  nixShellModule,
  guixShellModule
];

// src/modules/directory.ts
import { basename, isAbsolute, relative, sep as sep2 } from "node:path";
import { sanitizeTerminalText as sanitizeTerminalText3 } from "@narumitw/pi-tui-kit/terminal-text";
var DIRECTORY_REPO_ROOT_FORMAT = "[ $symbol ]($style)[$before_root_path]($before_repo_root_style)[$repo_root]($repo_root_style)[$path ]($style)[$read_only]($read_only_style)";
var MAX_SUBSTITUTED_PATH_LENGTH = 16384;
var MAX_SUBSTITUTIONS = 64;
var directoryModule = defineModule({
  name: "directory",
  variables: ["symbol", "path", "full_path", "before_root_path", "repo_root", "read_only"],
  defaults: {
    format: "[ $symbol $path ]($style)",
    symbol: "\u{1F4C1}",
    style: "cyan bold",
    disabled: false
  },
  fallbackStyle: true,
  styleDefaults: { repo_root_style: "", before_repo_root_style: "", read_only_style: "red" },
  styleVariables: ["style", "repo_root_style", "before_repo_root_style", "read_only_style"],
  resolveStyleVariables: ({ style, styles }) => ({
    style,
    repo_root_style: styles.repo_root_style || style,
    before_repo_root_style: styles.before_repo_root_style || style,
    read_only_style: styles.read_only_style ?? "red"
  }),
  options: {
    truncation_length: { kind: "integer", default: 3, minimum: 0, maximum: 1e6 },
    truncate_to_repo: { kind: "boolean", default: true },
    fish_style_pwd_dir_length: { kind: "integer", default: 0, minimum: 0, maximum: 1e3 },
    truncation_symbol: { kind: "string", default: "" },
    home_symbol: { kind: "string", default: "~" },
    use_os_path_sep: { kind: "boolean", default: true },
    use_logical_path: { kind: "boolean", default: true },
    // Empty is an inheritance sentinel, not an implicit second active format.
    repo_root_format: { kind: "string", default: "", allowEmpty: true },
    read_only: { kind: "string", default: "\u{1F512}", allowEmpty: true },
    substitutions: { kind: "substitutions", default: {} }
  },
  resolveFormat: (context, values) => values.repo_root ? directoryAlternateFormat(context.options, context.styles) : void 0,
  values: directoryValues
});
function directoryAlternateFormat(options, styles = {}) {
  return stringOption(options, "repo_root_format", "") || (styles.repo_root_style ? DIRECTORY_REPO_ROOT_FORMAT : void 0);
}
function directoryValues({ runtime, options, styles }) {
  const metadata = runtime.workspace?.modules.directory;
  const fullPath = sanitizeTerminalText3(
    booleanOption(options, "use_logical_path", true) ? runtime.cwd : metadata?.physical_path || runtime.cwd
  );
  const home = runtime.homeDir === void 0 ? void 0 : sanitizeTerminalText3(runtime.homeDir);
  const repoRoot = runtime.gitRoot === void 0 ? void 0 : sanitizeTerminalText3(runtime.gitRoot);
  const homeSymbol = sanitizeTerminalText3(stringOption(options, "home_symbol", "~"));
  const truncateToRepo = booleanOption(options, "truncate_to_repo", true);
  const substitutions = substitutionsOption(options);
  const homeContracted = contractPath(fullPath, home, homeSymbol);
  const repoPath = repoRoot ? contractRepositoryPath(fullPath, repoRoot) : void 0;
  const repoContracted = truncateToRepo && repoRoot && (!home || !samePath(repoRoot, home)) ? repoPath : void 0;
  const contracted = repoContracted ?? homeContracted;
  const substituted = substitutePath(contracted, substitutions);
  const componentResult = truncatePathComponents(substituted, numberOption(options, "truncation_length", 3));
  let path = componentResult.value;
  let prefix = "";
  if (repoContracted !== void 0 || componentResult.truncated) {
    const fishLength = numberOption(options, "fish_style_pwd_dir_length", 0);
    prefix = fishLength > 0 && substitutions.length === 0 ? fishPrefix(homeContracted, path, fishLength) : sanitizeTerminalText3(stringOption(options, "truncation_symbol", ""));
  }
  let beforeRoot = "";
  let root = "";
  if (directoryAlternateFormat(options, styles) && repoPath !== void 0 && repoRoot) {
    const split = splitRepositoryPath(contracted, substituted, path, repoPath, repoRoot, substitutions);
    if (split) {
      beforeRoot = prefix + split.before;
      root = split.root;
      path = split.after;
      prefix = "";
    }
  }
  if (!root) path = prefix + path;
  const fallback = basename(fullPath) || fullPath;
  const native = booleanOption(options, "use_os_path_sep", true);
  return {
    path: sanitizeTerminalText3(
      native ? useNativePathSeparator(path || (root ? "" : fallback)) : path || (root ? "" : fallback)
    ),
    before_root_path: sanitizeTerminalText3(native ? useNativePathSeparator(beforeRoot) : beforeRoot),
    repo_root: sanitizeTerminalText3(native ? useNativePathSeparator(root) : root),
    full_path: fullPath,
    read_only: metadata?.read_only === "true" ? sanitizeTerminalText3(stringOption(options, "read_only", "\u{1F512}")) : ""
  };
}
function substitutionsOption(options) {
  const value = options.substitutions;
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      if (!item || typeof item !== "object" || !("from" in item) || !("to" in item)) return [];
      if (typeof item.from !== "string" || typeof item.to !== "string") return [];
      return [
        {
          from: sanitizeTerminalText3(item.from),
          to: sanitizeTerminalText3(item.to),
          regex: "regex" in item && item.regex === true
        }
      ];
    });
  }
  return Object.entries(value).flatMap(
    ([from, to]) => typeof to === "string" ? [{ from: sanitizeTerminalText3(from), to: sanitizeTerminalText3(to) }] : []
  );
}
function substitutePath(path, substitutions) {
  if (path.length > MAX_SUBSTITUTED_PATH_LENGTH || substitutions.length > MAX_SUBSTITUTIONS) return path;
  let result = path;
  for (const { from, to, regex } of substitutions) {
    if (!from && !regex) continue;
    const next = regex ? replacePattern(from, result, to) : replaceLiteral(from, result, to);
    if (next === void 0 || next.length > MAX_SUBSTITUTED_PATH_LENGTH) return path;
    result = next;
  }
  return result;
}
function replaceLiteral(from, value, to) {
  const parts = [];
  let offset = 0;
  let length = 0;
  while (true) {
    const match = value.indexOf(from, offset);
    const end = match === -1 ? value.length : match;
    const part = value.slice(offset, end);
    length += part.length + (match === -1 ? 0 : to.length);
    if (length > MAX_SUBSTITUTED_PATH_LENGTH) return void 0;
    parts.push(part);
    if (match === -1) return parts.join("");
    parts.push(to);
    offset = match + from.length;
  }
}
function splitRepositoryPath(contracted, substituted, displayed, repoPath, repoRoot, substitutions) {
  if (!contracted.endsWith(repoPath) || !substituted.endsWith(displayed)) return void 0;
  const rootName = basename(repoRoot) || toSlashPath(repoRoot);
  const start = contracted.length - repoPath.length;
  const before = substitutePath(contracted.slice(0, start), substitutions);
  const root = substitutePath(rootName, substitutions);
  const after = substitutePath(repoPath.slice(rootName.length), substitutions);
  if (!root || before + root + after !== substituted) return void 0;
  const omitted = substituted.length - displayed.length;
  if (before.length < omitted) return void 0;
  return { before: before.slice(omitted), root, after };
}
function contractPath(path, root, replacement) {
  if (!root) return toSlashPath(path);
  const child = relativeWithin(path, root);
  if (child === void 0) return toSlashPath(path);
  return child ? `${replacement}/${child}` : replacement;
}
function contractRepositoryPath(path, root) {
  const child = relativeWithin(path, root);
  if (child === void 0) return void 0;
  const name = basename(root) || toSlashPath(root);
  return child ? `${name}/${child}` : name;
}
function relativeWithin(path, root) {
  const child = relative(root, path);
  if (child === "") return "";
  if (child === ".." || child.startsWith(`..${sep2}`) || isAbsolute(child)) return void 0;
  return toSlashPath(child);
}
function samePath(left, right) {
  return relative(left, right) === "";
}
function fishPrefix(source, displayed, length) {
  const prefix = source.endsWith(displayed) ? source.slice(0, -displayed.length) : "";
  if (!prefix) return "";
  return prefix.split("/").map((component) => abbreviateComponent(component, length)).join("/");
}
function abbreviateComponent(component, length) {
  if (!component) return "";
  const parts = graphemes(component);
  if (parts.length <= length) return component;
  return component.startsWith(".") ? parts.slice(0, length + 1).join("") : parts.slice(0, length).join("");
}
function numberOption(options, name, fallback) {
  const value = options[name];
  return typeof value === "number" ? value : fallback;
}
function stringOption(options, name, fallback) {
  const value = options[name];
  return typeof value === "string" ? value : fallback;
}
function booleanOption(options, name, fallback) {
  const value = options[name];
  return typeof value === "boolean" ? value : fallback;
}

// src/modules/execution.ts
var osModule = defineModule({
  name: "os",
  variables: ["symbol", "type", "name", "version", "edition", "codename"],
  defaults: {
    format: "[$symbol($name )]($style)",
    symbol: "",
    style: "bold white",
    disabled: true
  },
  options: {
    symbols: {
      kind: "string-map",
      default: { linux: "\u{1F427} ", macos: "\u{1F34E} ", windows: "\uE62A ", wsl: "\uF31A " }
    }
  },
  values: (context) => workspaceModuleValues("os", context)
});
var containerModule = defineModule({
  name: "container",
  variables: ["symbol", "name", "type"],
  defaults: {
    format: "[$symbol$name]($style) ",
    symbol: "\u2B22 ",
    style: "bold red dimmed",
    disabled: false
  },
  values: (context) => workspaceModuleValues("container", context)
});
var hostnameModule = defineModule({
  name: "hostname",
  variables: ["symbol", "hostname", "ssh_symbol"],
  defaults: {
    format: "[$ssh_symbol$hostname]($style) in ",
    symbol: "",
    style: "bold dimmed green",
    disabled: false
  },
  options: {
    ssh_only: { kind: "boolean", default: true },
    ssh_symbol: { kind: "string", default: "\u{1F310} " },
    detect_env_vars: { kind: "string-array", default: [], allowNegative: true },
    trim_at: { kind: "string", default: "." },
    aliases: { kind: "string-map", default: {} }
  },
  values: (context) => workspaceModuleValues("hostname", context)
});
var usernameModule = defineModule({
  name: "username",
  variables: ["symbol", "user"],
  defaults: {
    format: "[$user]($style) in ",
    symbol: "",
    style: "none",
    disabled: false
  },
  styleDefaults: {
    style_user: "yellow bold",
    style_root: "red bold"
  },
  styleVariables: ["style"],
  resolveStyleVariables: ({ runtime, styles }) => ({
    style: runtime.workspace?.styleSelectors?.username === "root" ? styles.style_root ?? "" : styles.style_user ?? ""
  }),
  options: {
    show_always: { kind: "boolean", default: false },
    aliases: { kind: "string-map", default: {} },
    detect_env_vars: { kind: "string-array", default: [] }
  },
  values: (context) => workspaceModuleValues("username", context)
});
var executionModules = [osModule, containerModule, hostnameModule, usernameModule];

// src/modules/extension-status.ts
var extensionStatusModule = defineModule({
  name: "extension_status",
  variables: ["symbol", "statuses", "count"],
  defaults: {
    format: "[$statuses]($style)",
    symbol: "",
    style: "dimmed white",
    disabled: false
  },
  values: ({ runtime, extensionStatus, palette }) => {
    const statuses = [...runtime.extensionStatuses.entries()].filter(([key, value]) => key !== "starship" && value.trim()).map(([key, value]) => ({ key, text: formatExtensionStatus(key, value, extensionStatus.icons) })).filter(({ text: text2 }) => text2.trim()).slice(0, extensionStatus.maxStatuses);
    if (statuses.length === 0) return void 0;
    const { separator, styles } = extensionStatus;
    const content = Object.keys(styles).length === 0 ? statuses.map(({ text: text2 }) => text2).join(separator) : statuses.flatMap(({ key, text: text2 }, index) => {
      const configured = configuredStatusValue(key, styles);
      const style = configured ?? (Object.hasOwn(styles, "fallback") ? styles.fallback : void 0);
      return [
        ...index > 0 ? [{ text: separator }] : [],
        { text: text2, style: style === void 0 ? void 0 : parseStyle(style, palette) ?? {} }
      ];
    });
    return { statuses: content, count: `${statuses.length}` };
  }
});
function formatExtensionStatus(key, value, configuredIcons) {
  const status = splitExtensionStatusIcon(stripExtensionStatusPrefix(key, value));
  const icon = extensionStatusIcon(key, status.icon, configuredIcons);
  const text2 = simplifyExtensionStatusText(status.text);
  return icon ? `${icon} ${text2}` : text2;
}
function extensionStatusIcon(key, leadingIcon, configuredIcons) {
  const configured = configuredStatusValue(key, configuredIcons);
  if (configured !== void 0) return configured;
  const fallback = Object.hasOwn(configuredIcons, "fallback") ? configuredIcons.fallback : void 0;
  return leadingIcon ?? fallback ?? "\u{1F50C}";
}
function configuredStatusValue(key, configured) {
  if (Object.hasOwn(configured, key)) return configured[key];
  let match;
  for (const [selector, value] of Object.entries(configured)) {
    if (!selector.endsWith(":*")) continue;
    const base = selector.slice(0, -2);
    if (!base || !key.startsWith(`${base}:`)) continue;
    if (!match || base.length > match.baseLength) match = { baseLength: base.length, value };
  }
  return match?.value;
}
function splitExtensionStatusIcon(value) {
  const trimmed = value.trim();
  const [first, ...rest] = trimmed.split(/\s+/u);
  if (first && isEmojiOnlyToken(first)) return { icon: first, text: rest.join(" ") };
  return { text: trimmed };
}
function isEmojiOnlyToken(value) {
  return /^(?=.*(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]\ufe0f?\u20e3))(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200d|\ufe0f|[0-9#*]\ufe0f?\u20e3)+$/u.test(
    value
  );
}
function stripExtensionStatusPrefix(key, value) {
  return value.trim().replace(new RegExp(`^${escapeRegExp(key)}\\s*:\\s*`, "iu"), "");
}
function simplifyExtensionStatusText(value) {
  return value.trim().replace(/\bready\b/giu, "\u2713").replace(/\bmissing\b/giu, "\u2717").replace(/,\s*/g, " ").replace(/\s+\([^)]*\)\s*$/u, "").replace(/\s+/gu, " ");
}
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// src/modules/fill.ts
var fillModule = defineModule({
  name: "fill",
  variables: ["symbol"],
  defaults: {
    format: "[$symbol]($style)",
    symbol: " ",
    style: "bold black",
    disabled: false
  },
  layout: "fill",
  values: () => ({})
});

// src/modules/git/branch.ts
var gitBranchModule = defineModule({
  name: "git_branch",
  variables: ["symbol", "branch", "remote_name", "remote_branch"],
  defaults: {
    format: "[ $symbol $branch ]($style)",
    symbol: "\u{1F33F}",
    style: "bold purple",
    disabled: false
  },
  options: {
    // Starship uses i64::MAX as its effective no-truncation default. Zero is the
    // equivalent stable TOML representation in pi-starship's bounded integer schema.
    truncation_length: { kind: "integer", default: 0, minimum: 0, maximum: 1e6 },
    truncation_symbol: { kind: "string", default: "\u2026" },
    only_attached: { kind: "boolean", default: false },
    // Pi formats historically expose both remote fields even for equal branches.
    always_show_remote: { kind: "boolean", default: true },
    ignore_branches: { kind: "string-array", default: [] },
    ignore_remotes: { kind: "string-array", default: [] },
    // The existing status collector does not expose bare repositories.
    ignore_bare_repo: { kind: "boolean", default: true }
  },
  values: ({ runtime, options }) => {
    const branch = runtime.gitBranchDetails;
    const name = branch?.name ?? runtime.gitBranch;
    if (!name || options.only_attached === true && branch?.detached) return void 0;
    if (options.ignore_bare_repo !== false && branch?.bare) return void 0;
    if (Array.isArray(options.ignore_branches) && options.ignore_branches.includes(name)) return void 0;
    const length = typeof options.truncation_length === "number" ? options.truncation_length : 0;
    const symbol = typeof options.truncation_symbol === "string" ? options.truncation_symbol : "\u2026";
    const truncatedName = truncateLeadingGraphemes(name, length, symbol);
    const remoteBranch = truncateLeadingGraphemes(branch?.remoteBranch ?? "", length, symbol);
    const showRemote = options.always_show_remote !== false || remoteBranch !== "" && remoteBranch !== truncatedName;
    const ignoreRemote = Array.isArray(options.ignore_remotes) && options.ignore_remotes.includes(branch?.remoteName ?? "");
    return {
      branch: truncatedName,
      remote_name: showRemote && !ignoreRemote ? truncateLeadingGraphemes(branch?.remoteName ?? "", length, symbol) : "",
      remote_branch: showRemote ? remoteBranch : ""
    };
  }
});

// src/modules/git/commit.ts
var DEFAULT_HASH_LENGTH = 7;
var gitCommitModule = defineModule({
  name: "git_commit",
  variables: ["symbol", "hash", "tag"],
  defaults: {
    format: "[ ($hash) ]($style)",
    symbol: "",
    style: "green bold",
    disabled: false
  },
  options: {
    commit_hash_length: { kind: "integer", default: DEFAULT_HASH_LENGTH, minimum: 0, maximum: 64 },
    only_detached: { kind: "boolean", default: false },
    tag_symbol: { kind: "string", default: " \u{1F3F7} " },
    tag_disabled: { kind: "boolean", default: false },
    tag_max_candidates: { kind: "integer", default: 0, minimum: 0, maximum: 100 }
  },
  values: ({ runtime, options }) => {
    const commit = runtime.gitCommit;
    if (!commit || options.only_detached === true && !commit.detached) return void 0;
    const hashLength = typeof options.commit_hash_length === "number" ? options.commit_hash_length : DEFAULT_HASH_LENGTH;
    return {
      hash: commit.hash.slice(0, hashLength),
      tag: commit.tag && options.tag_disabled !== true ? `${typeof options.tag_symbol === "string" ? options.tag_symbol : " \u{1F3F7} "}${commit.tag}` : ""
    };
  }
});

// src/modules/git/metrics.ts
var gitMetricsModule = defineModule({
  name: "git_metrics",
  variables: ["symbol", "added", "deleted"],
  defaults: {
    format: "([+$added]($added_style) )([-$deleted]($deleted_style) )",
    symbol: "",
    style: "none",
    disabled: true
  },
  styleDefaults: {
    added_style: "bold green",
    deleted_style: "bold red"
  },
  styleVariables: ["added_style", "deleted_style"],
  resolveStyleVariables: ({ styles }) => styles,
  options: {
    only_nonzero_diffs: { kind: "boolean", default: true },
    ignore_submodules: { kind: "boolean", default: false }
  },
  values: ({ runtime, options }) => {
    const metrics = runtime.gitMetrics;
    const onlyNonzero = options.only_nonzero_diffs !== false;
    if (!metrics || onlyNonzero && metrics.added === 0 && metrics.deleted === 0) return void 0;
    return {
      added: !onlyNonzero || metrics.added > 0 ? metrics.added.toString() : "",
      deleted: !onlyNonzero || metrics.deleted > 0 ? metrics.deleted.toString() : ""
    };
  }
});

// src/modules/git/state.ts
var STATE_OPTIONS = {
  REBASING: "rebase",
  MERGING: "merge",
  REVERTING: "revert",
  "CHERRY-PICKING": "cherry_pick",
  BISECTING: "bisect",
  AM: "am",
  "AM/REBASE": "am_or_rebase"
};
var gitStateModule = defineModule({
  name: "git_state",
  variables: ["symbol", "state", "progress_current", "progress_total"],
  defaults: {
    format: "[ ($state( $progress_current/$progress_total)) ]($style)",
    symbol: "",
    style: "bold yellow",
    disabled: false
  },
  options: {
    rebase: { kind: "string", default: "REBASING" },
    merge: { kind: "string", default: "MERGING" },
    revert: { kind: "string", default: "REVERTING" },
    cherry_pick: { kind: "string", default: "CHERRY-PICKING" },
    bisect: { kind: "string", default: "BISECTING" },
    am: { kind: "string", default: "AM" },
    am_or_rebase: { kind: "string", default: "AM/REBASE" }
  },
  values: ({ runtime, options }) => {
    const state = runtime.gitState;
    if (!state) return void 0;
    const key = STATE_OPTIONS[state.state];
    const label = typeof key === "string" ? options[key] : void 0;
    return {
      state: typeof label === "string" ? label : state.state,
      progress_current: state.progressCurrent?.toString() ?? "",
      progress_total: state.progressTotal?.toString() ?? ""
    };
  }
});

// src/modules/git/status.ts
var COUNT_VARIABLES = ["count"];
var DEFAULT_TEMPLATES = {
  ahead: "\u21E1$count",
  behind: "\u21E3$count",
  up_to_date: "",
  diverged: "\u21D5\u21E1$ahead_count\u21E3$behind_count",
  conflicted: "=$count",
  stashed: "\\$$count",
  deleted: "\u2718$count",
  renamed: "\xBB$count",
  modified: "!$count",
  typechanged: "T$count",
  staged: "+$count",
  untracked: "?$count",
  worktree_added: "A$count",
  worktree_deleted: "D$count",
  worktree_modified: "M$count",
  worktree_typechanged: "T$count",
  index_added: "A$count",
  index_deleted: "D$count",
  index_modified: "M$count",
  index_typechanged: "T$count"
};
var gitStatusModule = defineModule({
  name: "git_status",
  variables: [
    "symbol",
    "all_status",
    "ahead_behind",
    "ahead",
    "behind",
    "up_to_date",
    "diverged",
    "conflicted",
    "stashed",
    "deleted",
    "renamed",
    "modified",
    "typechanged",
    "staged",
    "untracked",
    "worktree_added",
    "worktree_deleted",
    "worktree_modified",
    "worktree_typechanged",
    "index_added",
    "index_deleted",
    "index_modified",
    "index_typechanged"
  ],
  defaults: {
    format: "[$all_status( $ahead_behind) ]($style)",
    symbol: "",
    style: "red bold",
    disabled: false
  },
  options: {
    ...Object.fromEntries(
      Object.entries(DEFAULT_TEMPLATES).map(([name, template]) => [
        name,
        {
          kind: "string",
          default: template,
          templateVariables: name === "diverged" ? ["ahead_count", "behind_count"] : name === "up_to_date" ? [] : COUNT_VARIABLES
        }
      ])
    ),
    ignore_submodules: { kind: "boolean", default: false }
  },
  values: ({ runtime, options, palette, requestedVariables }) => {
    if (!runtime.gitBranch || !runtime.gitStatus) return void 0;
    const status = runtime.gitStatus;
    const hasAhead = Number.isSafeInteger(status.ahead) && status.ahead > 0;
    const hasBehind = Number.isSafeInteger(status.behind) && status.behind > 0;
    const template = (name, variables) => renderStatusTemplate(templateOption(options, name), variables, palette);
    const count = (name, value) => countTemplate(options, name, value, palette);
    const ahead = count("ahead", status.ahead);
    const behind = count("behind", status.behind);
    const diverged = hasAhead && hasBehind ? template("diverged", { ahead_count: formatCount(status.ahead), behind_count: formatCount(status.behind) }) : [];
    const upToDate = status.upToDate && status.ahead === 0 && status.behind === 0 ? template("up_to_date", {}) : [];
    const values = {
      ahead,
      behind,
      up_to_date: upToDate,
      diverged,
      ahead_behind: hasAhead && hasBehind ? diverged : hasAhead ? ahead : hasBehind ? behind : upToDate,
      conflicted: count("conflicted", status.conflicted),
      stashed: count("stashed", status.stashed),
      deleted: count("deleted", status.deleted),
      renamed: count("renamed", status.renamed),
      modified: count("modified", status.modified),
      typechanged: count("typechanged", status.typechanged),
      staged: count("staged", status.staged),
      untracked: count("untracked", status.untracked),
      worktree_added: count("worktree_added", status.worktreeAdded),
      worktree_deleted: count("worktree_deleted", status.worktreeDeleted),
      worktree_modified: count("worktree_modified", status.worktreeModified),
      worktree_typechanged: count("worktree_typechanged", status.worktreeTypechanged),
      index_added: count("index_added", status.indexAdded),
      index_deleted: count("index_deleted", status.indexDeleted),
      index_modified: count("index_modified", status.indexModified),
      index_typechanged: count("index_typechanged", status.indexTypechanged)
    };
    const allStatus = joinStatusTemplates([
      values.conflicted,
      values.stashed,
      values.deleted,
      values.renamed,
      values.modified,
      values.typechanged,
      values.staged,
      values.untracked
    ]);
    const available = { ...values, all_status: allStatus };
    const requested = [...requestedVariables ?? []].filter((name) => Object.hasOwn(available, name));
    const visible = requested.length > 0 ? requested.map((name) => available[name]) : [allStatus, values.ahead_behind];
    return visible.some((value) => value.length > 0) ? available : void 0;
  }
});
function templateOption(options, name) {
  const option = options[name];
  return typeof option === "string" ? option : DEFAULT_TEMPLATES[name];
}
function countTemplate(options, name, value, palette) {
  return Number.isSafeInteger(value) && value > 0 ? renderStatusTemplate(templateOption(options, name), { count: formatCount(value) }, palette) : [];
}

// src/modules/git/worktree.ts
var gitWorktreeModule = defineModule({
  name: "git_worktree",
  variables: ["symbol", "name", "path"],
  defaults: {
    format: "[ $symbol $name ]($style)",
    symbol: "\u{1F333}",
    style: "cyan bold",
    disabled: false
  },
  values: ({ runtime }) => runtime.gitWorktree ? { name: runtime.gitWorktree.name, path: runtime.gitWorktree.path } : void 0
});

// src/modules/github-pr.ts
var githubPrModule = defineModule({
  name: "github_pr",
  variables: ["symbol", "number", "link", "state", "checks", "review", "status"],
  defaults: {
    format: "[ $symbol$link( \xB7 $status) ]($style)",
    symbol: "PR ",
    style: "bold blue",
    disabled: false
  },
  values: ({ runtime }) => {
    const snapshot = runtime.githubPr;
    if (!snapshot) return void 0;
    return {
      number: snapshot.number,
      link: snapshot.link,
      state: snapshot.state,
      checks: snapshot.checks,
      review: snapshot.review,
      status: snapshot.status
    };
  }
});

// src/modules/gitlab-mr.ts
var gitlabMrModule = defineModule({
  name: "gitlab_mr",
  variables: ["symbol", "number", "link", "state", "pipeline", "review", "status"],
  defaults: {
    format: "[ $symbol$link( \xB7 $status) ]($style)",
    symbol: "MR ",
    style: "bold yellow",
    disabled: true
  },
  values: ({ runtime }) => {
    const snapshot = runtime.gitlabMr;
    if (!snapshot) return void 0;
    return {
      number: snapshot.number,
      link: snapshot.link,
      state: snapshot.state,
      pipeline: snapshot.pipeline,
      review: snapshot.review,
      status: snapshot.status
    };
  }
});

// src/modules/jujutsu.ts
import { sanitizeTerminalText as sanitizeTerminalText4 } from "@narumitw/pi-tui-kit/terminal-text";
var jjBookmarkModule = defineModule({
  name: "jj_bookmark",
  variables: ["symbol", "bookmark", "remote", "diverged", "overflow_count"],
  defaults: {
    format: "on [$symbol$bookmark(@$remote)$diverged( \\(+$overflow_count others\\))]($style) ",
    symbol: "\uE0A0 ",
    style: "bold purple",
    disabled: true
  },
  options: {
    truncation_length: { kind: "integer", default: 65535, minimum: 0, maximum: 65535 },
    truncation_symbol: { kind: "string", default: "\u2026", allowEmpty: true },
    diverged_symbol: { kind: "string", default: "*", allowEmpty: true },
    ignore_names: { kind: "string-array", default: [] },
    ignore_remotes: { kind: "string-array", default: [] }
  },
  values(context) {
    const values = workspaceModuleValues("jj_bookmark", context);
    if (!values?.bookmarks) return void 0;
    let raw;
    try {
      raw = JSON.parse(values.bookmarks);
    } catch {
      return void 0;
    }
    if (!Array.isArray(raw)) return void 0;
    const parsed = raw.map(parseBookmark);
    if (parsed.some((bookmark2) => bookmark2 === void 0)) return void 0;
    const ignoredNames = stringList(context, "ignore_names");
    const ignoredRemotes = stringList(context, "ignore_remotes");
    const bookmarks = parsed.filter((bookmark2) => bookmark2 !== void 0).filter(
      ({ name, remote }) => !ignoredNames.includes(name) && (remote === void 0 || !ignoredRemotes.includes(remote))
    );
    const bookmark = bookmarks[0];
    if (!bookmark) return void 0;
    const length = integerOption(context, "truncation_length", 65535);
    const symbol = stringOption2(context, "truncation_symbol", "\u2026");
    const truncate = (value) => truncateLeadingGraphemes(value, length, symbol);
    return {
      bookmark: truncate(bookmark.name),
      remote: bookmark.remote === void 0 ? "" : truncate(bookmark.remote),
      diverged: bookmark.diverged ? stringOption2(context, "diverged_symbol", "*") : "",
      overflow_count: bookmarks.length > 1 ? String(bookmarks.length - 1) : ""
    };
  }
});
var jjChangeModule = defineModule({
  name: "jj_change",
  variables: ["change", "commit", "change_prefix", "change_suffix", "change_offset", "commit_prefix", "commit_suffix"],
  defaults: { format: "$change ", symbol: "", style: "none", disabled: true },
  styleDefaults: { prefix_style: "green bold", suffix_style: "dimmed", change_offset_style: "bold" },
  styleVariables: ["prefix_style", "suffix_style", "change_offset_style"],
  resolveStyleVariables: ({ styles }) => styles,
  options: {
    change_hash_length: { kind: "integer", default: 7, minimum: 0, maximum: 255 },
    commit_hash_length: { kind: "integer", default: 7, minimum: 0, maximum: 255 }
  },
  values(context) {
    const values = workspaceModuleValues("jj_change", context);
    if (!values) return void 0;
    const change = idParts(
      values.change_id ?? "",
      Number(values.change_prefix_len),
      integerOption(context, "change_hash_length", 7)
    );
    const commit = idParts(
      values.commit_id ?? "",
      Number(values.commit_prefix_len),
      integerOption(context, "commit_hash_length", 7)
    );
    const styled = (text2, role) => ({
      text: text2,
      style: parseStyle(context.styles?.[role] ?? "", context.palette)
    });
    const changeChunks = [styled(change.prefix, "prefix_style"), styled(change.suffix, "suffix_style")];
    if (values.change_offset !== void 0)
      changeChunks.push(styled(`/${values.change_offset}`, "change_offset_style"));
    return {
      change: changeChunks,
      commit: [styled(commit.prefix, "prefix_style"), styled(commit.suffix, "suffix_style")],
      change_prefix: change.prefix,
      change_suffix: change.suffix,
      change_offset: values.change_offset ?? "",
      commit_prefix: commit.prefix,
      commit_suffix: commit.suffix
    };
  }
});
var jjMetricsModule = defineModule({
  name: "jj_metrics",
  variables: ["added", "deleted"],
  defaults: {
    format: "([+$added]($added_style) )([-$deleted]($deleted_style) )",
    symbol: "",
    style: "none",
    disabled: true
  },
  styleDefaults: { added_style: "bold green", deleted_style: "bold red" },
  styleVariables: ["added_style", "deleted_style"],
  resolveStyleVariables: ({ styles }) => styles,
  options: { only_nonzero_diffs: { kind: "boolean", default: true } },
  values(context) {
    const values = workspaceModuleValues("jj_metrics", context);
    if (!values) return void 0;
    if (context.options.only_nonzero_diffs === false) return values;
    return { added: values.added === "0" ? "" : values.added, deleted: values.deleted === "0" ? "" : values.deleted };
  }
});
var statusTemplates = {
  conflicted: "!",
  description_empty: "\u25CC",
  description_present: "",
  hidden: "",
  immutable: "\u25C6",
  added: "+",
  copied: "=",
  deleted: "\u2718",
  modified: "~",
  renamed: "\xBB"
};
var jjStatusModule = defineModule({
  name: "jj_status",
  variables: [
    "all",
    "conflicted",
    "description",
    "hidden",
    "immutable",
    "added",
    "copied",
    "deleted",
    "modified",
    "renamed"
  ],
  defaults: { format: "([\\[$all\\]]($style) )", symbol: "", style: "bold red", disabled: true },
  options: Object.fromEntries(
    Object.entries(statusTemplates).map(([key, value]) => [
      key,
      {
        kind: "string",
        default: value,
        allowEmpty: true,
        templateVariables: ["added", "copied", "deleted", "modified", "renamed"].includes(key) ? ["count"] : []
      }
    ])
  ),
  values(context) {
    const snapshot = workspaceModuleValues("jj_status", context);
    if (!snapshot) return void 0;
    const values = {};
    const symbol = (name, active = true, count) => active ? statusValue(stringOption2(context, name, statusTemplates[name]), count, context) : [];
    values.conflicted = symbol("conflicted", snapshot.conflicted === "true");
    values.description = symbol(snapshot.has_description === "true" ? "description_present" : "description_empty");
    values.hidden = symbol("hidden", snapshot.hidden === "true");
    values.immutable = symbol("immutable", snapshot.immutable === "true");
    for (const name of ["added", "copied", "deleted", "modified", "renamed"]) {
      values[name] = symbol(name, Number(snapshot[name]) > 0, snapshot[name]);
    }
    values.all = Object.values(values).flatMap((value) => Array.isArray(value) ? value : []);
    return values;
  }
});
var jujutsuModules = [jjBookmarkModule, jjChangeModule, jjMetricsModule, jjStatusModule];
function parseBookmark(raw) {
  if (!raw || typeof raw !== "object" || !("name" in raw) || !("remote" in raw) || !("diverged" in raw) || typeof raw.name !== "string" || typeof raw.remote !== "string" || typeof raw.diverged !== "boolean")
    return void 0;
  const remote = sanitizeTerminalText4(raw.remote);
  return { name: sanitizeTerminalText4(raw.name), remote: remote || void 0, diverged: raw.diverged };
}
function idParts(id, prefixLength, hashLength) {
  const text2 = sanitizeTerminalText4(id);
  const start = Math.min(text2.length, Number.isFinite(prefixLength) ? Math.max(0, prefixLength) : 0);
  return { prefix: text2.slice(0, start), suffix: text2.slice(start, Math.max(start, hashLength)) };
}
function stringOption2(context, key, fallback) {
  const value = context.options[key];
  return typeof value === "string" ? sanitizeTerminalText4(value) : fallback;
}
function integerOption(context, key, fallback) {
  const value = context.options[key];
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : fallback;
}
function stringList(context, key) {
  const value = context.options[key];
  return Array.isArray(value) ? value.filter((item) => typeof item === "string").map(sanitizeTerminalText4) : [];
}
function statusValue(template, count, context) {
  return renderStatusTemplate(template, count === void 0 ? {} : { count }, context.palette);
}

// src/modules/languages.ts
var detectionOptions = {
  version_format: { kind: "string", default: "v$raw" },
  detect_files: { kind: "string-array", default: [], allowNegative: true },
  detect_extensions: { kind: "string-array", default: [], allowNegative: true },
  detect_folders: { kind: "string-array", default: [], allowNegative: true }
};
function languageModule(definition) {
  return defineModule({
    name: definition.name,
    variables: ["symbol", ...definition.variables],
    defaults: {
      format: definition.format,
      symbol: definition.symbol,
      style: definition.style,
      disabled: false
    },
    ...definition.requirementStyle ? {
      // Opt in to requirement styling without changing existing output or symbol-only work.
      styleDefaults: { not_capable_style: "none" },
      fallbackStyle: true,
      resolveStyleVariables: ({ runtime, style, styles }) => ({
        style: runtime.workspace?.styleSelectors?.[definition.name] === "not_capable" ? styles.not_capable_style ?? style : style
      })
    } : {},
    options: { ...detectionOptions, ...definition.options },
    values: (context) => workspaceModuleValues(definition.name, context)
  });
}
var nodejsModule = languageModule({
  name: "nodejs",
  variables: ["version", "engines_version"],
  format: "via [$symbol($version )]($style)",
  symbol: "\uE718 ",
  style: "bold green",
  requirementStyle: true
});
var pythonModule = languageModule({
  name: "python",
  variables: ["version", "virtualenv", "pyenv_prefix"],
  format: "via [$symbol$pyenv_prefix($version )(\\($virtualenv\\) )]($style)",
  symbol: "\uE235 ",
  style: "yellow bold",
  options: {
    pyenv_version_name: { kind: "boolean", default: false },
    pyenv_prefix: { kind: "string", default: "pyenv " },
    python_binary: { kind: "command-alternatives", default: [] },
    detect_env_vars: { kind: "string-array", default: [], allowNegative: true },
    generic_venv_names: { kind: "string-array", default: [] }
  }
});
var rustModule = languageModule({
  name: "rust",
  variables: ["version", "numver", "toolchain"],
  format: "via [$symbol($version )]($style)",
  symbol: "\uE7A8 ",
  style: "bold red"
});
var golangModule = languageModule({
  name: "golang",
  variables: ["version", "mod_version"],
  format: "via [$symbol($version )]($style)",
  symbol: "\uE627 ",
  style: "bold cyan",
  requirementStyle: true
});
var bunModule = languageModule({
  name: "bun",
  variables: ["version"],
  format: "via [$symbol($version )]($style)",
  symbol: "\u{1F35E} ",
  style: "bold red"
});
var denoModule = languageModule({
  name: "deno",
  variables: ["version"],
  format: "via [$symbol($version )]($style)",
  symbol: "\u{1F995} ",
  style: "green bold"
});
var languageModules = [nodejsModule, pythonModule, rustModule, golangModule, bunModule, denoModule];

// src/modules/model.ts
import { sanitizeTerminalText as sanitizeTerminalText5 } from "@narumitw/pi-tui-kit/terminal-text";
var TRUNCATION_DIRECTIONS = ["start", "middle", "end"];
var graphemeSegmenter2 = new Intl.Segmenter(void 0, { granularity: "grapheme" });
var modelModule = defineModule({
  name: "model",
  variables: ["symbol", "model"],
  defaults: {
    format: "[$symbol $model ]($style)",
    symbol: "\u{1F916}",
    style: "bold blue",
    disabled: false
  },
  styleRuleSelectors: {
    provider: ({ runtime }) => runtime.model?.provider,
    model: ({ runtime }) => runtime.model?.id
  },
  options: {
    shorten_model: { kind: "boolean", default: false },
    truncation_length: { kind: "integer", default: 0, minimum: 0, maximum: 1e3 },
    truncation_symbol: { kind: "string", default: "\u2026" },
    truncation_direction: {
      kind: "string-enum",
      default: "end",
      values: TRUNCATION_DIRECTIONS
    },
    model_aliases: { kind: "string-map", default: {} }
  },
  values: ({ runtime, options }) => {
    if (!runtime.model) return void 0;
    const length = typeof options.truncation_length === "number" ? options.truncation_length : 0;
    const symbol = typeof options.truncation_symbol === "string" ? options.truncation_symbol : "\u2026";
    const direction = isTruncationDirection(options.truncation_direction) ? options.truncation_direction : "end";
    const aliases = options.model_aliases;
    const aliasMap = aliases && typeof aliases === "object" && !Array.isArray(aliases) ? aliases : void 0;
    const alias = aliasMap && Object.hasOwn(aliasMap, runtime.model.id) ? aliasMap[runtime.model.id] : void 0;
    const model = alias ?? (options.shorten_model === true ? shortenModel(runtime.model.id) : runtime.model.id);
    return {
      model: truncateModel(model, length, symbol, direction)
    };
  }
});
function truncateModel(model, length, symbol, direction) {
  const safeModel = sanitizeTerminalText5(model);
  if (length === 0) return safeModel;
  const graphemes3 = [...graphemeSegmenter2.segment(safeModel)].map(({ segment }) => segment);
  if (graphemes3.length <= length) return safeModel;
  const safeSymbol = sanitizeTerminalText5(symbol);
  switch (direction) {
    case "start":
      return `${safeSymbol}${graphemes3.slice(-length).join("")}`;
    case "middle": {
      const headLength = Math.ceil(length / 2);
      const tailLength = Math.floor(length / 2);
      const tail = tailLength > 0 ? graphemes3.slice(-tailLength).join("") : "";
      return `${graphemes3.slice(0, headLength).join("")}${safeSymbol}${tail}`;
    }
    case "end":
      return `${graphemes3.slice(0, length).join("")}${safeSymbol}`;
  }
}
function isTruncationDirection(value) {
  return TRUNCATION_DIRECTIONS.includes(value);
}
function shortenModel(model) {
  return sanitizeTerminalText5(model).replace(/^claude-/u, "").replace(/-20\d{6}$/u, "").replace(/-latest$/u, "");
}

// src/modules/package.ts
var packageModule = defineModule({
  name: "package",
  variables: ["symbol", "version", "source"],
  defaults: {
    format: "via [$symbol$version]($style) ",
    symbol: "\u{1F4E6} ",
    style: "bold 208",
    disabled: false
  },
  options: {
    version_format: { kind: "string", default: "v$raw" },
    display_private: { kind: "boolean", default: true }
  },
  values: (context) => workspaceModuleValues("package", context)
});

// src/modules/provider.ts
import { sanitizeTerminalText as sanitizeTerminalText6 } from "@narumitw/pi-tui-kit/terminal-text";
var PROVIDER_ALIASES_KEY = "provider_aliases";
var providerModule = defineModule({
  name: "provider",
  variables: ["symbol", "provider"],
  defaults: {
    format: "[$symbol $provider ]($style)",
    symbol: "\u{1F50C}",
    style: "bold blue",
    disabled: false
  },
  styleRuleSelectors: {
    provider: ({ runtime }) => runtime.model?.provider
  },
  options: {
    [PROVIDER_ALIASES_KEY]: { kind: "string-map", default: {} }
  },
  values: ({ runtime, options }) => {
    if (!runtime.model) return void 0;
    const aliases = options[PROVIDER_ALIASES_KEY];
    const aliasMap = aliases && typeof aliases === "object" && !Array.isArray(aliases) ? aliases : void 0;
    const alias = aliasMap && Object.hasOwn(aliasMap, runtime.model.provider) ? aliasMap[runtime.model.provider] : void 0;
    return { provider: sanitizeTerminalText6(alias ?? runtime.model.provider) };
  }
});

// src/modules/system.ts
import { sanitizeTerminalText as sanitizeTerminalText7 } from "@narumitw/pi-tui-kit/terminal-text";
var memoryUsageModule = defineModule({
  name: "memory_usage",
  variables: ["symbol", "ram", "ram_pct", "swap", "swap_pct"],
  defaults: {
    format: "via $symbol[$ram( | $swap)]($style) ",
    symbol: "\u{1F40F} ",
    style: "white bold dimmed",
    disabled: true
  },
  options: { threshold: { kind: "number", default: 75, minimum: -100, maximum: 1e4 } },
  values: (context) => workspaceModuleValues("memory_usage", context)
});
var batteryModule = defineModule({
  name: "battery",
  variables: ["symbol", "percentage"],
  defaults: { format: "[$symbol$percentage]($style) ", symbol: "", style: "none", disabled: true },
  displayDefaults: [{ threshold: 10, style: "red bold", hidden: false }],
  styleVariables: ["style"],
  resolveStyleVariables: ({ runtime, display }) => {
    const raw = runtime.workspace?.modules.battery?.percentage_raw;
    if (raw === void 0) return void 0;
    const percentage = Number(raw);
    if (!Number.isFinite(percentage)) return void 0;
    const selected = display.reduce(
      (best, rule) => percentage <= rule.threshold && (best === void 0 || rule.threshold < best.threshold) ? rule : best,
      void 0
    );
    return selected && !selected.hidden ? { style: selected.style } : void 0;
  },
  options: {
    full_symbol: { kind: "string", default: "\u{F0079} ", allowEmpty: true },
    charging_symbol: { kind: "string", default: "\u{F0084} ", allowEmpty: true },
    discharging_symbol: { kind: "string", default: "\u{F0083} ", allowEmpty: true },
    unknown_symbol: { kind: "string", default: "\u{F0091} ", allowEmpty: true },
    empty_symbol: { kind: "string", default: "\u{F008E} ", allowEmpty: true }
  },
  values(context) {
    const values = workspaceModuleValues("battery", context);
    if (!values) return void 0;
    const state = values.state;
    const key = `${state === "full" || state === "charging" || state === "discharging" || state === "empty" ? state : "unknown"}_symbol`;
    const symbol = context.options[key];
    return { percentage: values.percentage, symbol: typeof symbol === "string" ? sanitizeTerminalText7(symbol) : "" };
  }
});
var systemModules = [memoryUsageModule, batteryModule];

// src/modules/thinking.ts
var THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max"
];
function thinkingLevelOf(value) {
  return THINKING_LEVELS.find((level) => level === value);
}
var thinkingModule = defineModule({
  name: "thinking",
  variables: ["symbol", "level"],
  defaults: {
    format: "[$symbol $level ]($style)",
    symbol: "\u{1F9E0}",
    style: "bold purple",
    disabled: false
  },
  styleDefaults: Object.fromEntries(THINKING_LEVELS.map((level) => [`style_${level}`, ""])),
  fallbackStyle: true,
  styleVariables: ["style"],
  styleRuleSelectors: {
    provider: ({ runtime }) => runtime.model?.provider,
    level: ({ runtime }) => runtime.thinkingLevel
  },
  resolveStyleVariables: ({ runtime, styles, style }) => {
    const level = thinkingLevelOf(runtime.thinkingLevel);
    return { style: level && styles[`style_${level}`] || style };
  },
  values: ({ runtime }) => ({ level: runtime.thinkingLevel })
});

// src/modules/time-format.ts
var MAX_TIME_FORMAT_LENGTH = 256;
var MAX_TIME_ZONE_LENGTH = 128;
var MAX_TIME_RANGE_LENGTH = 64;
var FORMAT_TOKEN = /%%|%:z|%[HIMSpPRTrYmdFz]/gu;
var cachedZone;
function formatClockTime(now, options) {
  if (!Number.isFinite(now.getTime())) return void 0;
  if (!isInsideTimeRange(now, options.time_range)) return void 0;
  const fallback = options.use_12hr === true ? "%I:%M %p" : "%H:%M";
  const format = validTimeFormat(options.time_format) ? options.time_format : fallback;
  const parts = clockParts(now, options.utc_time_offset);
  const hour12 = parts.hour % 12 || 12;
  const period = parts.hour < 12 ? "AM" : "PM";
  const hours = pad(parts.hour);
  const minutes = pad(parts.minute);
  const seconds = pad(parts.second);
  const date = `${parts.year.toString().padStart(4, "0")}-${pad(parts.month)}-${pad(parts.day)}`;
  const tokens = {
    "%%": "%",
    "%H": hours,
    "%I": pad(hour12),
    "%M": minutes,
    "%S": seconds,
    "%p": period,
    "%P": period.toLowerCase(),
    "%R": `${hours}:${minutes}`,
    "%T": `${hours}:${minutes}:${seconds}`,
    // Jiff's %r uses an unpadded 12-hour value.
    "%r": `${hour12}:${minutes}:${seconds} ${period}`,
    "%Y": parts.year.toString().padStart(4, "0"),
    "%m": pad(parts.month),
    "%d": pad(parts.day),
    "%F": date,
    "%z": offsetText(parts.offsetSeconds, ""),
    "%:z": offsetText(parts.offsetSeconds, ":")
  };
  return format.replace(FORMAT_TOKEN, (token) => tokens[token] ?? token);
}
function validTimeFormat(format) {
  return typeof format === "string" && format.length > 0 && format.length <= MAX_TIME_FORMAT_LENGTH && !format.replace(FORMAT_TOKEN, "").includes("%");
}
function isInsideTimeRange(now, range) {
  if (typeof range !== "string" || range.length > MAX_TIME_RANGE_LENGTH) return true;
  const endpoints = range.split("-");
  if (endpoints.length !== 2) return true;
  const start = parseRangeEndpoint(endpoints[0] ?? "");
  const end = parseRangeEndpoint(endpoints[1] ?? "");
  const current = ((now.getHours() * 60 + now.getMinutes()) * 60 + now.getSeconds()) * 1e3 + now.getMilliseconds();
  if (start === void 0 && end === void 0) return true;
  if (start === void 0) return current < end;
  if (end === void 0) return current > start;
  return start < end ? current > start && current < end : current > start || current < end;
}
function parseRangeEndpoint(value) {
  const match = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/u.exec(value);
  if (!match) return void 0;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] ?? 0);
  if (hour > 23 || minute > 59 || second > 59) return void 0;
  return ((hour * 60 + minute) * 60 + second) * 1e3 + Number((match[4] ?? "").padEnd(3, "0"));
}
function clockParts(now, zone) {
  if (typeof zone !== "string" || zone === "local" || zone.length > MAX_TIME_ZONE_LENGTH) return localParts(now);
  if (/^[+-]?\d{1,2}(?:\.\d{1,6})?$/u.test(zone)) {
    const hours = Number(zone);
    if (hours > -24 && hours < 24) {
      const offsetSeconds = Math.trunc(hours * 3600);
      const shifted = new Date(now.getTime() + offsetSeconds * 1e3);
      return {
        year: shifted.getUTCFullYear(),
        month: shifted.getUTCMonth() + 1,
        day: shifted.getUTCDate(),
        hour: shifted.getUTCHours(),
        minute: shifted.getUTCMinutes(),
        second: shifted.getUTCSeconds(),
        offsetSeconds
      };
    }
    return localParts(now);
  }
  if (!/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+.-]+)+)$/u.test(zone)) return localParts(now);
  try {
    if (cachedZone?.name !== zone) {
      cachedZone = {
        name: zone,
        formatter: new Intl.DateTimeFormat("en-US", {
          timeZone: zone,
          calendar: "iso8601",
          numberingSystem: "latn",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hourCycle: "h23"
        })
      };
    }
    const values = Object.fromEntries(cachedZone.formatter.formatToParts(now).map(({ type, value }) => [type, value]));
    const parts = {
      year: Number(values.year),
      month: Number(values.month),
      day: Number(values.day),
      hour: Number(values.hour),
      minute: Number(values.minute),
      second: Number(values.second)
    };
    const wallTime = /* @__PURE__ */ new Date(0);
    wallTime.setUTCFullYear(parts.year, parts.month - 1, parts.day);
    wallTime.setUTCHours(parts.hour, parts.minute, parts.second, 0);
    return {
      ...parts,
      offsetSeconds: (wallTime.getTime() - Math.floor(now.getTime() / 1e3) * 1e3) / 1e3
    };
  } catch {
    return localParts(now);
  }
}
function localParts(now) {
  return {
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    day: now.getDate(),
    hour: now.getHours(),
    minute: now.getMinutes(),
    second: now.getSeconds(),
    offsetSeconds: -now.getTimezoneOffset() * 60
  };
}
function pad(value) {
  return value.toString().padStart(2, "0");
}
function offsetText(seconds, separator) {
  const absolute = Math.abs(seconds);
  return `${seconds < 0 ? "-" : "+"}${pad(Math.floor(absolute / 3600))}${separator}${pad(Math.floor(absolute % 3600 / 60))}`;
}

// src/modules/time.ts
var timeModule = defineModule({
  name: "time",
  variables: ["symbol", "time"],
  defaults: {
    format: "[$symbol $time ]($style)",
    symbol: "\u{1F552}",
    style: "bold yellow",
    disabled: false
  },
  options: {
    use_12hr: { kind: "boolean", default: false },
    time_format: { kind: "string", default: "", allowEmpty: true },
    utc_time_offset: { kind: "string", default: "local" },
    time_range: { kind: "string", default: "-", allowEmpty: true }
  },
  values: ({ runtime, options }) => {
    const time = formatClockTime(runtime.now, options);
    return time === void 0 ? void 0 : { time };
  }
});

// src/modules/tokens.ts
var tokensModule = defineModule({
  name: "tokens",
  variables: ["symbol", "input", "output", "total"],
  defaults: {
    format: "[$symbol \u2191$input \u2193$output ]($style)",
    symbol: "\u{1F522}",
    style: "bold cyan",
    disabled: false
  },
  values: ({ runtime }) => ({
    input: formatCount(runtime.tokenTotals.input),
    output: formatCount(runtime.tokenTotals.output),
    total: formatCount(runtime.tokenTotals.input + runtime.tokenTotals.output)
  })
});

// src/modules/tokens-per-second.ts
var tokensPerSecondModule = defineModule({
  name: "tokens_per_second",
  variables: ["symbol", "rate"],
  defaults: {
    format: "[$rate tok/s ]($style)",
    symbol: "",
    style: "bold cyan",
    disabled: true
  },
  values: ({ runtime }) => runtime.tokensPerSecond === void 0 ? void 0 : { rate: runtime.tokensPerSecond.toFixed(1) }
});

// src/modules/turn.ts
var turnModule = defineModule({
  name: "turn",
  variables: ["symbol", "count"],
  defaults: {
    format: "[$symbol #$count ]($style)",
    symbol: "\u{1F501}",
    style: "bold purple",
    disabled: false
  },
  values: ({ runtime }) => ({ count: `${runtime.turnCount}` })
});

// src/modules/catalog.ts
var MODULE_IMPLEMENTATIONS = [
  brandModule,
  providerModule,
  modelModule,
  thinkingModule,
  directoryModule,
  gitWorktreeModule,
  gitBranchModule,
  githubPrModule,
  gitlabMrModule,
  gitCommitModule,
  gitStateModule,
  gitMetricsModule,
  gitStatusModule,
  ...jujutsuModules,
  packageModule,
  ...languageModules,
  ...developmentModules,
  ...deploymentModules,
  ...cloudModules,
  ...executionModules,
  ...systemModules,
  activityModule,
  contextModule,
  tokensModule,
  tokensPerSecondModule,
  cacheModule,
  costModule,
  timeModule,
  turnModule,
  fillModule,
  // Keep arbitrary third-party statuses after the native modules.
  extensionStatusModule
];
var MODULE_DESCRIPTIONS = {
  activity: "Current Pi activity, extension UI wait, or most recently completed tool.",
  aws: "Active AWS profile and region.",
  azure: "Active Azure subscription and optional username.",
  battery: "Local battery charge and charging state on supported platforms.",
  brand: "pi-starship brand mark.",
  bun: "Bun version detected in the current workspace.",
  cache: "Prompt-cache usage and latest cache hit rate.",
  conda: "Active Conda environment.",
  container: "Current container or remote development environment.",
  context: "Current model context-window usage.",
  cost: "Session cost, provider-total provenance, and subscription state.",
  deno: "Deno version detected in the current workspace.",
  directory: "Current working directory.",
  direnv: "Current direnv loading and permission state.",
  docker_context: "Active Docker context.",
  extension_status: "Statuses published through Pi's extension-neutral status map.",
  fill: "Flexible spacing that aligns content within the footer width.",
  gcloud: "Active Google Cloud project, account, and region.",
  git_branch: "Current Git branch and upstream identity.",
  git_commit: "Current Git commit hash or tag.",
  git_metrics: "Added and deleted lines in the current Git worktree.",
  git_state: "Current Git operation such as merge, rebase, or cherry-pick.",
  git_status: "Current Git worktree and index status summary.",
  git_worktree: "Current linked Git worktree identity.",
  github_pr: "Current branch's GitHub pull request state, checks, and review.",
  gitlab_mr: "Current branch's GitLab merge request state, pipeline, and review.",
  golang: "Go version detected in the current workspace.",
  guix_shell: "Current Guix shell state.",
  hostname: "Current host name, normally shown for remote sessions.",
  jj_bookmark: "Closest ancestor bookmark in the current Jujutsu repository.",
  jj_change: "Current Jujutsu change and commit identity.",
  jj_metrics: "Added and deleted lines in the current Jujutsu change.",
  jj_status: "Current Jujutsu change status.",
  kubernetes: "Active Kubernetes context, namespace, cluster, and user.",
  memory_usage: "Current system memory and available swap usage.",
  mise: "Current mise configuration health.",
  model: "Current Pi model.",
  nix_shell: "Current Nix shell state, name, and nesting level.",
  nodejs: "Node.js version detected in the current workspace.",
  openstack: "Active OpenStack cloud and project.",
  os: "Current operating system identity.",
  package: "Current workspace package version and manifest source.",
  pixi: "Active Pixi environment and project.",
  provider: "Current Pi model provider.",
  python: "Python version, virtual environment, and pyenv state.",
  rust: "Rust toolchain detected in the current workspace.",
  terraform: "Active Terraform workspace and version.",
  thinking: "Current Pi thinking level or streaming state.",
  time: "Current local time.",
  tokens: "Session input and output token totals.",
  tokens_per_second: "Average output tokens per second for the latest completed assistant response on the active branch.",
  turn: "Current user-turn count.",
  username: "Current user identity when configured to display."
};
var MODULE_DEFINITIONS = MODULE_IMPLEMENTATIONS.map((definition) => ({
  ...definition,
  description: MODULE_DESCRIPTIONS[definition.name]
}));
var MODULE_NAMES = MODULE_IMPLEMENTATIONS.map((definition) => definition.name);

// src/root-references.ts
var EXTENSION_STATUS_PREFIX = "extension_status.";
function extensionStatusKey(reference) {
  if (!reference.startsWith(EXTENSION_STATUS_PREFIX)) return void 0;
  const key = reference.slice(EXTENSION_STATUS_PREFIX.length);
  return key.length > 0 ? key : void 0;
}

// src/config.ts
var MODULE_CONTENT_VARIABLES = Object.fromEntries(
  MODULE_DEFINITIONS.map((definition) => [definition.name, definition.variables])
);
var BUILT_IN_FORMAT_DOCUMENT = String.raw`format = """
$brand\
$model\
$thinking\
$directory\
$git_branch\
$git_status\
$activity\
$context\
$time"""`;
var BUILT_IN_FORMAT = "$brand$model$thinking$directory$git_branch$git_status$activity$context$time";
var BUILT_IN_MODULES = Object.fromEntries(
  MODULE_DEFINITIONS.map(({ name, defaults, styleDefaults, displayDefaults, options }) => [
    name,
    {
      ...defaults,
      formatAst: parseFormat(defaults.format),
      styles: { ...styleDefaults },
      styleRules: [],
      display: structuredClone(displayDefaults ?? []),
      options: Object.fromEntries(
        Object.entries(options ?? {}).map(([key, schema]) => [key, cloneOptionValue(schema.default)])
      )
    }
  ])
);
var BUILT_IN_CONFIG = {
  format: BUILT_IN_FORMAT,
  formatAst: parseFormat(BUILT_IN_FORMAT),
  palette: void 0,
  palettes: {},
  modules: BUILT_IN_MODULES,
  extensionStatus: { separator: " \u2022 ", maxStatuses: 5, icons: {}, styles: {} }
};
var BUILT_IN_EXAMPLE = `# Native Pi modules with Starship-compatible format and style syntax.
${BUILT_IN_FORMAT_DOCUMENT}
`;
function normalizeConfig(value) {
  const config = cloneBuiltInConfig();
  const diagnostics = [];
  if (!isRecord(value)) {
    return {
      config,
      diagnostics: [diagnostic("error", "", "Settings must contain a TOML table")]
    };
  }
  const knownRoot = /* @__PURE__ */ new Set(["format", "palette", "palettes", "editor", ...MODULE_NAMES]);
  for (const key of Object.keys(value)) {
    if (!knownRoot.has(key)) diagnostics.push(unknownDiagnostic(key));
  }
  if (value.format !== void 0) {
    if (typeof value.format !== "string") {
      diagnostics.push(typeDiagnostic("format", "string"));
    } else {
      try {
        config.formatAst = parseFormat(value.format);
        config.format = value.format;
      } catch (error) {
        diagnostics.push(diagnostic("warning", "format", `Invalid format; using built-in: ${formatError(error)}`));
      }
    }
  }
  if (value.palettes !== void 0) {
    if (!isRecord(value.palettes)) {
      diagnostics.push(typeDiagnostic("palettes", "table"));
    } else {
      for (const [paletteName, paletteValue] of Object.entries(value.palettes)) {
        if (!isRecord(paletteValue)) {
          diagnostics.push(typeDiagnostic(`palettes.${paletteName}`, "table"));
          continue;
        }
        const palette2 = {};
        for (const [name, color] of Object.entries(paletteValue)) {
          if (typeof color !== "string" || !parseColor(color)) {
            diagnostics.push(
              diagnostic(
                "warning",
                `palettes.${paletteName}.${name}`,
                "Palette colors must be named, ANSI 0-255, #RRGGBB, or pi:<role>"
              )
            );
            continue;
          }
          setOwn(palette2, name, color);
        }
        setOwn(config.palettes, paletteName, palette2);
      }
    }
  }
  if (value.palette !== void 0) {
    if (typeof value.palette !== "string") diagnostics.push(typeDiagnostic("palette", "string"));
    else {
      config.palette = value.palette;
      if (!Object.hasOwn(config.palettes, value.palette)) {
        diagnostics.push(diagnostic("warning", "palette", `Unknown palette ${JSON.stringify(value.palette)}`));
      }
    }
  }
  for (const name of MODULE_NAMES) {
    const moduleValue = value[name];
    if (moduleValue === void 0) continue;
    if (!isRecord(moduleValue)) {
      diagnostics.push(typeDiagnostic(name, "table"));
      continue;
    }
    normalizeModule(name, moduleValue, config, diagnostics);
  }
  validateFormatVariables(config.formatAst, /* @__PURE__ */ new Set([...MODULE_NAMES, "all"]), "format", diagnostics);
  validateStyleVariables(config.formatAst, /* @__PURE__ */ new Set(), "format", diagnostics);
  const palette = activePalette(config);
  const editor = normalizeEditor(value.editor, palette, diagnostics);
  if (editor) config.editor = editor;
  validateLiteralStyles(config.formatAst, palette, "format", diagnostics);
  for (const definition of MODULE_DEFINITIONS) {
    const name = definition.name;
    const module = config.modules[name];
    validateFormatVariables(module.formatAst, new Set(MODULE_CONTENT_VARIABLES[name]), `${name}.format`, diagnostics);
    validateStyleVariables(
      module.formatAst,
      new Set(definition.styleVariables ?? ["style"]),
      `${name}.format`,
      diagnostics
    );
    validateLiteralStyles(module.formatAst, palette, `${name}.format`, diagnostics);
    if (definition.styleDefaults) {
      if (definition.fallbackStyle) {
        validateModuleStyleField(name, "style", module, palette, diagnostics);
      }
      for (const field of Object.keys(definition.styleDefaults)) {
        validateModuleStyleField(name, field, module, palette, diagnostics);
      }
    } else if (!definition.displayDefaults) {
      validateModuleStyleField(name, "style", module, palette, diagnostics);
    }
  }
  return { config, diagnostics };
}
var graphemes2 = new Intl.Segmenter(void 0, { granularity: "grapheme" });
function normalizeEditor(value, palette, diagnostics) {
  if (value === void 0) return void 0;
  if (!isRecord(value)) {
    diagnostics.push(typeDiagnostic("editor", "table"));
    return void 0;
  }
  const editor = {};
  for (const [key, table] of Object.entries(value)) {
    const path = `editor.${key}`;
    if (key !== "top_border" && key !== "bottom_border") {
      diagnostics.push(unknownDiagnostic(path));
      continue;
    }
    if (!isRecord(table)) {
      diagnostics.push(typeDiagnostic(path, "table"));
      continue;
    }
    const top = key === "top_border";
    const border = {};
    for (const field of Object.keys(table)) {
      if (field !== "symbol" && field !== "style" && field !== "format" && !(top && field === "working_format")) {
        diagnostics.push(unknownDiagnostic(`${path}.${field}`));
      }
    }
    const symbol = table.symbol;
    if (symbol !== void 0) {
      if (typeof symbol !== "string") diagnostics.push(typeDiagnostic(`${path}.symbol`, "string"));
      else if (!isSingleLineText(symbol) || graphemes2.segment(symbol).containing(0)?.segment !== symbol || visibleWidth2(symbol) !== 1) {
        diagnostics.push(diagnostic("warning", `${path}.symbol`, "Expected one printable, one-cell grapheme"));
      } else border.symbol = symbol;
    }
    const style = table.style;
    if (style !== void 0) {
      if (typeof style !== "string") diagnostics.push(typeDiagnostic(`${path}.style`, "string"));
      else if (!isSingleLineText(style) || !isValidStyle(style, palette)) {
        diagnostics.push(diagnostic("warning", `${path}.style`, "Invalid border style; using the native border color"));
      } else border.style = style;
    }
    const format = normalizeBorderFormat(table.format, `${path}.format`, border.style, palette, diagnostics);
    if (format) border.format = format;
    if (top) {
      const working = normalizeBorderFormat(
        table.working_format,
        `${path}.working_format`,
        border.style,
        palette,
        diagnostics,
        true
      );
      if (working) border.workingFormat = working;
    }
    if (Object.keys(border).length > 0) editor[top ? "top" : "bottom"] = border;
  }
  return editor.top || editor.bottom ? editor : void 0;
}
function normalizeBorderFormat(value, path, style, palette, diagnostics, working = false) {
  if (value === void 0) return void 0;
  if (typeof value !== "string") {
    diagnostics.push(typeDiagnostic(path, "string"));
    return void 0;
  }
  const initialDiagnostics = diagnostics.length;
  try {
    if (!isSingleLineText(value)) throw new Error("Expected one line with no terminal control characters");
    const ast = parseFormat(value);
    validateFormatVariables(ast, new Set(working ? ["fill", "working"] : ["fill"]), path, diagnostics);
    validateStyleVariables(ast, /* @__PURE__ */ new Set(["style"]), path, diagnostics);
    if (initialDiagnostics !== diagnostics.length) return void 0;
    let workingReferences = 0;
    const checkStyle = (expression) => {
      const parsed = parseStyleResult(expression, palette);
      if (!parsed.valid) throw new Error(`Invalid style ${JSON.stringify(expression)}`);
      if (working && parsed.style?.hidden) throw new Error("Working format cannot use hidden styles");
    };
    const visit = (nodes) => {
      for (const node of nodes) {
        if (node.type === "variable" && node.name === "working") workingReferences += 1;
        if (working && node.type === "variable" && node.name === "fill" && style !== void 0) checkStyle(style);
        if (node.type === "group") checkStyle(formatStyleString(node.style, { style }));
        if (node.type === "group" || node.type === "conditional") visit(node.children);
      }
    };
    visit(ast);
    if (working && workingReferences !== 1) throw new Error("Expected exactly one $working reference");
    return { source: value, ast };
  } catch (error) {
    diagnostics.push(diagnostic("warning", path, `Invalid border format; using the default: ${formatError(error)}`));
    return void 0;
  }
}
function normalizeModule(name, value, config, diagnostics) {
  const definition = MODULE_DEFINITIONS.find((candidate) => candidate.name === name);
  if (!definition) return;
  const optionSchemas = definition.options ?? {};
  const known = /* @__PURE__ */ new Set(["format", "symbol", "disabled", ...Object.keys(optionSchemas)]);
  if (definition.styleDefaults) {
    if (definition.fallbackStyle) known.add("style");
    for (const field of Object.keys(definition.styleDefaults)) known.add(field);
  } else if (!definition.displayDefaults) known.add("style");
  if (definition.displayDefaults) known.add("display");
  if (definition.styleRuleSelectors) known.add("style_rules");
  if (name === "extension_status") {
    known.add("separator");
    known.add("max_statuses");
    known.add("icons");
    known.add("styles");
  }
  for (const key of Object.keys(value)) {
    if (!known.has(key)) diagnostics.push(unknownDiagnostic(`${name}.${key}`));
  }
  const module = config.modules[name];
  if (value.format !== void 0) {
    if (typeof value.format !== "string") diagnostics.push(typeDiagnostic(`${name}.format`, "string"));
    else {
      try {
        module.formatAst = parseFormat(value.format);
        module.format = value.format;
      } catch (error) {
        diagnostics.push(
          diagnostic("warning", `${name}.format`, `Invalid format; using module default: ${formatError(error)}`)
        );
      }
    }
  }
  if (value.symbol !== void 0) {
    if (typeof value.symbol !== "string") {
      diagnostics.push(typeDiagnostic(`${name}.symbol`, "string"));
    } else module.symbol = value.symbol;
  }
  if (definition.styleDefaults && definition.fallbackStyle && value.style !== void 0) {
    if (typeof value.style !== "string") {
      diagnostics.push(typeDiagnostic(`${name}.style`, "string"));
    } else module.style = value.style;
  }
  if (definition.styleDefaults) {
    for (const field of Object.keys(definition.styleDefaults)) {
      if (value[field] === void 0) continue;
      if (typeof value[field] !== "string") {
        diagnostics.push(typeDiagnostic(`${name}.${field}`, "string"));
      } else module.styles[field] = value[field];
    }
  } else if (!definition.displayDefaults && value.style !== void 0) {
    if (typeof value.style !== "string") {
      diagnostics.push(typeDiagnostic(`${name}.style`, "string"));
    } else module.style = value.style;
  }
  if (definition.displayDefaults && value.display !== void 0) {
    module.display = normalizeDisplay(
      name,
      value.display,
      definition.displayDefaults,
      activePalette(config),
      diagnostics
    );
  }
  if (definition.styleRuleSelectors && value.style_rules !== void 0) {
    module.styleRules = normalizeStyleRules(
      name,
      value.style_rules,
      new Set(Object.keys(definition.styleRuleSelectors)),
      activePalette(config),
      diagnostics
    );
  }
  if (value.disabled !== void 0) {
    if (typeof value.disabled !== "boolean") {
      diagnostics.push(typeDiagnostic(`${name}.disabled`, "boolean"));
    } else module.disabled = value.disabled;
  }
  for (const [key, schema] of Object.entries(optionSchemas)) {
    if (value[key] === void 0) continue;
    const normalized = normalizeModuleOption(value[key], schema, activePalette(config));
    if (normalized.ok && name === "directory" && key === "repo_root_format" && typeof normalized.value === "string") {
      try {
        const ast = parseFormat(normalized.value);
        if (normalized.value.length > 4096 || [...formatVariables(ast)].some((variable) => !definition.variables.includes(variable)) || [...styleVariables(ast)].some((variable) => !definition.styleVariables?.includes(variable)))
          throw new Error("Unknown format variable");
        validateLiteralStyles(ast, activePalette(config), `${name}.${key}`, diagnostics);
      } catch {
        diagnostics.push(diagnostic("warning", `${name}.${key}`, "Invalid repository-root format; using the default"));
        continue;
      }
    }
    if (normalized.ok) module.options[key] = normalized.value;
    else diagnostics.push(diagnostic("warning", `${name}.${key}`, normalized.message));
  }
  if (name !== "extension_status") return;
  if (value.separator !== void 0) {
    if (typeof value.separator !== "string") {
      diagnostics.push(typeDiagnostic("extension_status.separator", "string"));
    } else config.extensionStatus.separator = value.separator;
  }
  if (value.max_statuses !== void 0) {
    if (typeof value.max_statuses !== "number" || !Number.isInteger(value.max_statuses) || value.max_statuses < 0 || value.max_statuses > 100) {
      diagnostics.push(
        diagnostic("warning", "extension_status.max_statuses", "Expected an integer from 0 through 100")
      );
    } else config.extensionStatus.maxStatuses = value.max_statuses;
  }
  if (value.icons !== void 0) {
    if (!isRecord(value.icons)) diagnostics.push(typeDiagnostic("extension_status.icons", "table"));
    else {
      config.extensionStatus.icons = Object.fromEntries(
        Object.entries(value.icons).flatMap(([key, icon]) => {
          if (typeof icon === "string") return [[key, icon]];
          diagnostics.push(typeDiagnostic(`extension_status.icons.${key}`, "string"));
          return [];
        })
      );
    }
  }
  if (value.styles !== void 0) {
    if (!isRecord(value.styles)) diagnostics.push(typeDiagnostic("extension_status.styles", "table"));
    else {
      config.extensionStatus.styles = Object.fromEntries(
        Object.entries(value.styles).flatMap(([key, style]) => {
          if (typeof style === "string" && isValidStyle(style, activePalette(config))) return [[key, style]];
          diagnostics.push(
            diagnostic("warning", `extension_status.styles.${key}`, "Expected a valid Starship style string; ignored")
          );
          return [];
        })
      );
    }
  }
}
function cloneBuiltInConfig() {
  return {
    ...BUILT_IN_CONFIG,
    formatAst: structuredClone(BUILT_IN_CONFIG.formatAst),
    palettes: Object.fromEntries(
      Object.entries(BUILT_IN_CONFIG.palettes).map(([name, colors]) => [name, { ...colors }])
    ),
    modules: Object.fromEntries(
      MODULE_NAMES.map((name) => [
        name,
        {
          ...BUILT_IN_CONFIG.modules[name],
          formatAst: structuredClone(BUILT_IN_CONFIG.modules[name].formatAst),
          styles: { ...BUILT_IN_CONFIG.modules[name].styles },
          styleRules: structuredClone(BUILT_IN_CONFIG.modules[name].styleRules),
          display: structuredClone(BUILT_IN_CONFIG.modules[name].display),
          options: structuredClone(BUILT_IN_CONFIG.modules[name].options)
        }
      ])
    ),
    extensionStatus: {
      ...BUILT_IN_CONFIG.extensionStatus,
      icons: { ...BUILT_IN_CONFIG.extensionStatus.icons },
      styles: { ...BUILT_IN_CONFIG.extensionStatus.styles }
    }
  };
}
function validateFormatVariables(ast, allowed, path, diagnostics) {
  for (const variable of formatVariables(ast)) {
    if (allowed.has(variable) || path === "format" && extensionStatusKey(variable) !== void 0) continue;
    diagnostics.push(
      diagnostic("warning", path, `Unknown variable ${JSON.stringify(variable)} in ${path} was ignored`)
    );
  }
}
function validateStyleVariables(ast, allowed, path, diagnostics) {
  for (const variable of styleVariables(ast)) {
    if (allowed.has(variable)) continue;
    diagnostics.push(
      diagnostic("warning", path, `Unknown style variable ${JSON.stringify(variable)} in ${path} was ignored`)
    );
  }
}
function validateModuleStyleField(name, field, module, palette, diagnostics) {
  const style = field === "style" ? module.style : module.styles[field];
  if (style === void 0 || isValidStyle(style, palette)) return;
  diagnostics.push(
    diagnostic("warning", `${name}.${field}`, `Invalid style ${JSON.stringify(style)}; using the module default`)
  );
  if (field === "style") module.style = BUILT_IN_CONFIG.modules[name].style;
  else {
    const fallback = BUILT_IN_CONFIG.modules[name].styles[field];
    if (fallback !== void 0) module.styles[field] = fallback;
  }
}
function normalizeStyleRules(name, value, allowedSelectors, palette, diagnostics) {
  if (!Array.isArray(value)) {
    diagnostics.push(typeDiagnostic(`${name}.style_rules`, "array of tables"));
    return [];
  }
  const result = [];
  for (const [index, entry] of value.entries()) {
    const path = `${name}.style_rules.${index}`;
    if (!isRecord(entry)) {
      diagnostics.push(diagnostic("warning", path, "Expected a table; rule ignored"));
      continue;
    }
    let valid = true;
    for (const field of Object.keys(entry)) {
      if (field !== "style" && !allowedSelectors.has(field)) {
        diagnostics.push(diagnostic("warning", `${path}.${field}`, "Unknown style-rule field; rule ignored"));
        valid = false;
      }
    }
    if (typeof entry.style !== "string" || !isValidStyle(entry.style, palette)) {
      diagnostics.push(diagnostic("warning", `${path}.style`, "Expected a valid Starship style string; rule ignored"));
      valid = false;
    }
    const selectors = {};
    for (const selector of allowedSelectors) {
      if (entry[selector] === void 0) continue;
      if (typeof entry[selector] !== "string") {
        diagnostics.push(diagnostic("warning", `${path}.${selector}`, "Expected string; rule ignored"));
        valid = false;
      } else setOwn(selectors, selector, entry[selector]);
    }
    if (valid) result.push({ style: entry.style, selectors });
  }
  return result;
}
function normalizeDisplay(name, value, defaults, palette, diagnostics) {
  if (!Array.isArray(value)) {
    diagnostics.push(typeDiagnostic(`${name}.display`, "array of tables"));
    return defaults.map((entry) => ({ ...entry }));
  }
  const result = [];
  for (const [index, entry] of value.entries()) {
    const path = `${name}.display.${index}`;
    if (!isRecord(entry)) {
      diagnostics.push(typeDiagnostic(path, "table"));
      continue;
    }
    for (const field of Object.keys(entry)) {
      if (!(/* @__PURE__ */ new Set(["threshold", "style", "hidden"])).has(field)) {
        diagnostics.push(unknownDiagnostic(`${path}.${field}`));
      }
    }
    let valid = true;
    if (typeof entry.threshold !== "number" || !Number.isFinite(entry.threshold)) {
      diagnostics.push(diagnostic("warning", `${path}.threshold`, "Expected a finite number"));
      valid = false;
    }
    if (typeof entry.style !== "string" || !isValidStyle(entry.style, palette)) {
      diagnostics.push(diagnostic("warning", `${path}.style`, "Expected a valid Starship style string"));
      valid = false;
    }
    if (typeof entry.hidden !== "boolean") {
      diagnostics.push(typeDiagnostic(`${path}.hidden`, "boolean"));
      valid = false;
    }
    if (valid) {
      result.push({
        threshold: entry.threshold,
        style: entry.style,
        hidden: entry.hidden
      });
    }
  }
  if (result.length > 0) return result;
  diagnostics.push(diagnostic("warning", `${name}.display`, "Expected at least one valid entry; using defaults"));
  return defaults.map((entry) => ({ ...entry }));
}
function validateLiteralStyles(ast, palette, path, diagnostics) {
  for (const node of ast) {
    if (node.type === "group" && node.style.every((part) => part.type === "text")) {
      const style = node.style.map((part) => part.type === "text" ? part.value : "").join("");
      if (!isValidStyle(style, palette)) {
        diagnostics.push(
          diagnostic("warning", path, `Invalid literal style ${JSON.stringify(style)}; rendered unstyled`)
        );
      }
    }
    if (node.type === "group" || node.type === "conditional") {
      validateLiteralStyles(node.children, palette, path, diagnostics);
    }
  }
}
function cloneOptionValue(value) {
  return typeof value === "object" ? structuredClone(value) : value;
}
function setOwn(record2, key, value) {
  Object.defineProperty(record2, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true
  });
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function typeDiagnostic(path, type) {
  return diagnostic("warning", path, `Expected ${type}; using the default value`);
}
function unknownDiagnostic(path) {
  return diagnostic("warning", path, `Unknown setting ${JSON.stringify(path)} was ignored`);
}
function diagnostic(severity, path, message) {
  return { severity, path, message };
}
function formatError(error) {
  return error instanceof Error ? error.message : String(error);
}
function activePalette(config) {
  return ownPalette(config.palettes, config.palette) ?? {};
}
function ownPalette(palettes, name) {
  return name !== void 0 && Object.hasOwn(palettes, name) ? palettes[name] : void 0;
}
export {
  normalizeConfig
};

/** Tool names that execute automatically without prompting the user. */
export const AUTO_APPROVE_TOOLS = new Set([
    "Read",
    "Glob",
    "Grep",
]);
/** Returns 'auto' for read-only tools, 'ask' for everything else. */
export function decide(toolName) {
    return AUTO_APPROVE_TOOLS.has(toolName) ? "auto" : "ask";
}
//# sourceMappingURL=tool_gate.js.map
import { registerHooks } from "node:module";
import ts from "typescript";

/** Node only strips types; the vendored ask card has parameter properties in a few files, which `typescript` compiles here.
 * The source maps let `check:diff` (`--enable-source-maps`) count coverage on their own lines. */
export function compileAskCard(): void {
	registerHooks({
		load(url, context, nextLoad) {
			if (!/\/rpiv-ask-user-question\/(answer-channel|view\/transcript|view\/components\/submit-picker)\.ts$/.test(url)) return nextLoad(url, context);
			const source = ts.sys.readFile(new URL(url).pathname)!;
			const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext, verbatimModuleSyntax: true, inlineSourceMap: true }, fileName: new URL(url).pathname });
			return { format: "module", shortCircuit: true, source: outputText };
		},
	});
}

// sigma.js 2 and 3 (docs/tutorials/node-link.md): replaces sigma's label renderer. Checked by
// ../browser-checks.mjs (with a stand-in renderer: sigma needs WebGL) and, in a browser, by
// ts/packages/playground/test/graphs.pw.mjs.
// --8<-- [start:sigma]
import { labelSigma } from "@label-anything/extras/sigma";

// renderer: new Sigma(graph, container); re-solves after camera moves (debounced)
export function labelGraph(renderer) {
  return labelSigma(renderer, {
    priority: (key, attrs) => attrs.size,  // larger nodes first
    debounce: 120,
    edgeLabels: true,                      // edge labels along their lines (default: renderEdgeLabels)
  });
}
// --8<-- [end:sigma]

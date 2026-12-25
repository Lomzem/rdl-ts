import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const ALLOWED_DEPS = {
  source: [],
  preprocess: ["source"],
  syntax: ["source"],
  values: ["source", "syntax"],
  map: ["source", "values"],
  elaborate: ["source", "preprocess", "syntax", "values", "map"],
  project: ["source", "preprocess", "syntax", "values", "map", "elaborate"],
  edit: ["source", "syntax", "map", "elaborate", "project"],
  export: ["source", "map"],
  compare: ["source", "map", "elaborate"],
  cli: ["source", "preprocess", "map", "elaborate", "project", "compare"],
};

function featureBoundary(context) {
  const filename = resolve(context.cwd, context.filename);
  const path = relative(src, filename).split(sep);
  const feature = path.length > 1 && path[0] !== ".." ? path[0] : undefined;

  function checkImport({ source }) {
    if (typeof source?.value !== "string" || !source.value.startsWith(".")) return;
    const target = relative(src, resolve(dirname(filename), source.value)).split(sep);
    const [dependency, file] = target;
    if (dependency === ".." || dependency === feature) return;
    if (!feature && target.length === 1 && dependency === "index.js") return;

    if (target.length !== 2 || file !== "index.js") {
      context.report({
        node: source,
        message: "Import through the feature's index.js instead of its internal files.",
      });
    } else if (
      feature &&
      (!Object.hasOwn(ALLOWED_DEPS, feature) || !ALLOWED_DEPS[feature].includes(dependency))
    ) {
      context.report({
        node: source,
        message: `Feature '${feature}' cannot depend on '${dependency}'.`,
      });
    }
  }

  return {
    Program(node) {
      if (path.length === 1 && path[0] !== "index.ts") {
        context.report({
          node,
          message: "Move this file to src/<feature>/. Only src/index.ts may be at the root.",
        });
      }
    },
    ImportDeclaration: checkImport,
    ImportExpression: checkImport,
    ExportNamedDeclaration: checkImport,
    ExportAllDeclaration: checkImport,
  };
}

export default {
  meta: { name: "rdl" },
  rules: {
    "no-try": {
      create(context) {
        function report(node) {
          context.report({ node, message: "Use Result instead of try/catch." });
        }
        return { TryStatement: report, CatchClause: report };
      },
    },
    "no-throw": {
      create(context) {
        return {
          ThrowStatement(node) {
            context.report({ node, message: "Return a Result instead of throwing." });
          },
        };
      },
    },
    "no-disable-comment": {
      create(context) {
        return {
          Program() {
            for (const comment of context.sourceCode.getAllComments()) {
              if (/(?:oxlint|eslint)-disable/u.test(comment.value)) {
                context.report({
                  loc: { line: 1, column: 0 },
                  message: `Remove the disable comment on line ${comment.loc.start.line} and fix the lint violation.`,
                });
              }
            }
          },
        };
      },
    },
    "feature-boundary": { create: featureBoundary },
  },
};

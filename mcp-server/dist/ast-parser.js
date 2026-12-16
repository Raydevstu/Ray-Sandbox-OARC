/**
 * mcp-server/ast-parser.ts
 * Extracts structural metadata (functions, imports) from code files.
 * Fails safely if tree-sitter native bindings are missing or fail to compile.
 * Mirrors lib/engine/ast-parser.ts for the self-contained mcp-server package.
 */
import { createRequire } from "module";
const require = createRequire(import.meta.url);
let Parser;
let TypeScript;
let JavaScript;
try {
    Parser = require("tree-sitter");
    TypeScript = require("tree-sitter-typescript").typescript;
    JavaScript = require("tree-sitter-javascript").language ?? require("tree-sitter-javascript").javascript;
}
catch {
    Parser = undefined;
    TypeScript = undefined;
    JavaScript = undefined;
}
function getLanguage(language) {
    return language === "javascript" ? JavaScript : TypeScript;
}
export function parseCodeStructure(code, language = "typescript") {
    if (!Parser || !getLanguage(language))
        return [];
    try {
        const parser = new Parser();
        parser.setLanguage(getLanguage(language));
        const tree = parser.parse(code);
        const nodes = [];
        const traverse = (node) => {
            if (node.type === "function_declaration" || node.type === "method_definition") {
                const nameNode = node.childForFieldName("name");
                if (nameNode) {
                    nodes.push({ type: "function", name: nameNode.text, line: node.startPosition.row });
                }
            }
            if (node.type === "import_statement") {
                const parts = node.text.split(/\s+/);
                nodes.push({ type: "import", name: parts[1] ?? "unknown", line: node.startPosition.row });
            }
            if (node.type === "class_declaration") {
                const nameNode = node.childForFieldName("name");
                if (nameNode) {
                    nodes.push({ type: "class", name: nameNode.text, line: node.startPosition.row });
                }
            }
            if (node.type === "lexical_declaration") {
                for (let i = 0; i < node.childCount; i++) {
                    const child = node.child(i);
                    if (child.type === "variable_declarator") {
                        const nameNode = child.childForFieldName("name");
                        if (nameNode) {
                            nodes.push({ type: "variable", name: nameNode.text, line: child.startPosition.row });
                        }
                    }
                }
            }
            for (let i = 0; i < node.childCount; i++) {
                traverse(node.child(i));
            }
        };
        traverse(tree.rootNode);
        return nodes;
    }
    catch {
        return [];
    }
}

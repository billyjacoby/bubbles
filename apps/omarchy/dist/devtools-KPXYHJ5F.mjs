import { createRequire as __bubblesCreateRequire } from "node:module"; const require = __bubblesCreateRequire(import.meta.url);
import {
  wrapper_default
} from "./chunk-R6QD3UPJ.mjs";
import "./chunk-NWJBQBX3.mjs";

// ../../node_modules/.pnpm/ink@6.8.0_@types+react@19.3.0_react@19.2.8/node_modules/ink/build/devtools-window-polyfill.js
var customGlobal = global;
customGlobal.WebSocket ||= wrapper_default;
customGlobal.window ||= global;
customGlobal.self ||= global;
customGlobal.window.__REACT_DEVTOOLS_COMPONENT_FILTERS__ = [
  {
    // ComponentFilterElementType
    type: 1,
    // ElementTypeHostComponent
    value: 7,
    isEnabled: true
  },
  {
    // ComponentFilterDisplayName
    type: 2,
    value: "InternalApp",
    isEnabled: true,
    isValid: true
  },
  {
    // ComponentFilterDisplayName
    type: 2,
    value: "InternalAppContext",
    isEnabled: true,
    isValid: true
  },
  {
    // ComponentFilterDisplayName
    type: 2,
    value: "InternalStdoutContext",
    isEnabled: true,
    isValid: true
  },
  {
    // ComponentFilterDisplayName
    type: 2,
    value: "InternalStderrContext",
    isEnabled: true,
    isValid: true
  },
  {
    // ComponentFilterDisplayName
    type: 2,
    value: "InternalStdinContext",
    isEnabled: true,
    isValid: true
  },
  {
    // ComponentFilterDisplayName
    type: 2,
    value: "InternalFocusContext",
    isEnabled: true,
    isValid: true
  }
];

// devtools-stub.mjs
var devtools_stub_default = {
  initialize() {
  },
  connectToDevTools() {
  }
};

// ../../node_modules/.pnpm/ink@6.8.0_@types+react@19.3.0_react@19.2.8/node_modules/ink/build/devtools.js
devtools_stub_default.initialize();
devtools_stub_default.connectToDevTools();

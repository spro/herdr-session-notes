export class View {}
export const div = null, svg = null, image = null, h_flex = null, v_flex = null,
  EditorState = null, Editor = null, TextView = null, TextareaState = null, Textarea = null,
  ScrollHandle = null, spaces = null, machines = null, agents = null, panes = null, focused = null,
  theme = null, settings = null, run = null, exec = null, appHome = null,
  checking = null, knownAgents = null, watchFolder = null, window = null, nextCommand = null,
  props = null, openOverlay = null, closeOverlay = null, shared = null, setShared = null, layout = null;
export const home = () => "/mock-home";
export const io = {};
export const writeTextFile = async (...args) => io.write(...args);
export const readTextFile = async (path) => io.read(path);
export const notify = (message) => io.messages.push(message);

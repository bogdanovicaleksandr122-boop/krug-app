export class EndpointError extends Error {
  constructor(description, parameters) {
    super(description);
    if (typeof description !== 'string') throw new TypeError('description must be a string');
    if (parameters !== undefined && (parameters === null || typeof parameters !== 'object' || Array.isArray(parameters))) {
      throw new TypeError('parameters must be a plain object');
    }
    this.description = description;
    this.parameters = parameters;
  }
}
export class BotApiError extends Error {
  constructor(method, code, description, parameters) {
    super(description);
    this.method = method;
    this.code = code;
    this.description = description;
    this.parameters = parameters;
  }
}
export class InputFile {
  constructor(bytes, filename, opts = {}) {
    this.bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    this.filename = filename;
    this.type = opts.type;
  }
}

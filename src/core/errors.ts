const messages = {
  EMPTY_INPUT: "Empty input",
  INPUT_TOO_LARGE: "Input too large",
  UNSUPPORTED_LANGUAGE: "Unsupported language",
  UNKNOWN_DETECTOR: "Unknown detector for this language",
  DUPLICATE_DETECTOR: "Duplicate detector ID for this language",
  INVALID_DETECTOR_ID: "Invalid detector ID",
  WASM_INIT_FAILED: "WASM initialization failed",
  SYNTAX_ERROR: "Invalid Python syntax",
  PARSE_FAILED: "Parse failed",
  DETECTOR_FAILED: "Detector failed",
  DISPOSED: "Analyzer has been disposed",
  BUSY: "Analyzer is busy",
};

export type AnalysisErrorCode = keyof typeof messages;

// 入力を含む可能性がある元の例外を message や cause に引き継がない。
export class AnalysisError extends Error {
  readonly code: AnalysisErrorCode;

  constructor(code: AnalysisErrorCode) {
    super(messages[code]);
    this.name = "AnalysisError";
    this.code = code;
  }
}

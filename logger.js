/**
 * Simple logger that detects if it's running in a deployed environment (Cloud Run/Functions)
 * or locally, and formats logs accordingly for the best experience in both.
 */
export class Logger {
  /**
   * Detects whether logs should use the deployed environment’s structured format.
   */
  constructor() {
    // K_SERVICE is set by Cloud Run and Cloud Functions (2nd gen)
    // FUNCTION_TARGET or FUNCTION_NAME are often set in Cloud Functions
    this.isDeployed = !!(process.env.K_SERVICE || process.env.FUNCTION_TARGET || process.env.FUNCTION_NAME);
  }

  /**
   * Core logging method.
   *
   * @param {string} message The message to log.
   * @param {string} severity GCP severity level (DEBUG, INFO, WARNING, ERROR, etc.)
   * @param {object} [fields] - Structured event metadata.
   */
  #log(message, severity, fields) {
    if (this.isDeployed) {
      // Structured logging for GCP: handles multi-line strings perfectly.
      // Cloud Logging will show this as a single entry, but you can expand it
      // in the console to see the full multi-line text.
      console.log(
        JSON.stringify({
          severity,
          ...fields,
          message: typeof message === 'string' ? message : JSON.stringify(message),
        })
      );
    } else {
      // Simple local logging: just use the standard console.
      const consoleMethod = this.#getConsoleMethod(severity);
      console[consoleMethod](message);
    }
  }

  action(service, operation, message) {
    this.#log(`🟣 [ACTION] ${message}`, 'NOTICE', { tag: 'ACTION', service, operation });
  }

  match(rule, icon) {
    this.#log(`🔵 [MATCH] ${icon} ${rule}`, 'INFO', { tag: 'MATCH', rule });
  }

  skip(message) {
    this.#log(`⚪ [SKIP] ${message}`, 'DEBUG', { tag: 'SKIP' });
  }

  /**
   * Logs an informational message.
   *
   * @param {unknown} msg - Message to log.
   */
  info(msg) {
    this.#log(msg, 'INFO');
  }

  /**
   * Logs a warning.
   *
   * @param {unknown} msg - Message to log.
   */
  warn(msg) {
    this.#log(msg, 'WARNING');
  }

  /**
   * Logs an error.
   *
   * @param {unknown} msg - Message to log.
   */
  error(msg) {
    this.#log(msg, 'ERROR');
  }

  /**
   * Logs a debug message.
   *
   * @param {unknown} msg - Message to log.
   */
  debug(msg) {
    this.#log(msg, 'DEBUG');
  }

  /**
   * Maps a severity to the local console method.
   *
   * @param {string} severity - Cloud Logging severity.
   * @returns {'log' | 'warn' | 'error'} Console method name.
   */
  #getConsoleMethod(severity) {
    switch (severity) {
      case 'WARNING':
        return 'warn';
      case 'ERROR':
        return 'error';
      default:
        return 'log';
    }
  }
}

export const logger = new Logger();

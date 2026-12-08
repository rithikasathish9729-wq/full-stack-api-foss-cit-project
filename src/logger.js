'use strict';

/**
 * Winston logger that:
 *  - prints human-readable logs to the console (for local dev)
 *  - ships structured logs to the OpenTelemetry Collector via the OTel logs SDK,
 *    which are automatically correlated with the active trace/span (trace_id, span_id).
 */

const winston = require('winston');
const { OpenTelemetryTransportV3 } = require('@opentelemetry/winston-transport');

const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  defaultMeta: { service: process.env.OTEL_SERVICE_NAME || 'shopping-api' },
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.printf(({ level, message, timestamp, ...meta }) => {
          const extra = Object.keys(meta).length ? JSON.stringify(meta) : '';
          return `${timestamp} [${level}] ${message} ${extra}`;
        })
      ),
    }),
    // Ships logs to the Collector -> Loki, auto-enriched with trace context.
    new OpenTelemetryTransportV3(),
  ],
});

module.exports = logger;

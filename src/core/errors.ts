import { Data } from 'effect';

export class PsdParseError extends Data.TaggedError('PsdParseError')<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export class PsdExportError extends Data.TaggedError('PsdExportError')<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export class ImageDecodeError extends Data.TaggedError('ImageDecodeError')<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export class ColorSamplingError extends Data.TaggedError('ColorSamplingError')<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export class VisionApiError extends Data.TaggedError('VisionApiError')<{
  readonly message: string;
  readonly status?: number;
  readonly retryable: boolean;
  readonly cause?: unknown;
}> {}

export class VisionSchemaError extends Data.TaggedError('VisionSchemaError')<{
  readonly message: string;
  readonly rawText?: string;
  readonly cause?: unknown;
}> {}

export type AppCoreError =
  | PsdParseError
  | PsdExportError
  | ImageDecodeError
  | ColorSamplingError
  | VisionApiError
  | VisionSchemaError;

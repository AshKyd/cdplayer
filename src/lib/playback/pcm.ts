/**
 * Converts headerless 16-bit little-endian interleaved stereo PCM into one Float32Array per channel.
 * Done by hand (not `decodeAudioData`) because CD audio has no container to decode.
 */
export const int16InterleavedToChannels = (pcm: ArrayBuffer): [Float32Array, Float32Array] => {
  const samples = new Int16Array(pcm, 0, Math.floor(pcm.byteLength / 4) * 2);
  const frameCount = samples.length / 2;
  const left = new Float32Array(frameCount);
  const right = new Float32Array(frameCount);

  for (let frame = 0; frame < frameCount; frame++) {
    left[frame] = samples[frame * 2] / 32768;
    right[frame] = samples[frame * 2 + 1] / 32768;
  }
  return [left, right];
};

interface MeasureOpeningOptions {
  /** One array of samples (-1 to 1) per channel. */
  channels: Float32Array[];
  sampleRate: number;
  /** How much of the start to look at. */
  seconds?: number;
}

/**
 * The loudest sample and the largest step between neighbouring samples in the first `seconds` of audio, across
 * all channels, rounded for the debug log. Tracks usually open quietly, and a click in the data shows as a large
 * step, so this tells a scratch read from the drive apart from one made by the audio output.
 */
export const measureOpening = ({
  channels,
  sampleRate,
  seconds = 0.2,
}: MeasureOpeningOptions): { peak: number; largestJump: number } => {
  const frameCount = Math.round(sampleRate * seconds);
  const measureChannel = (samples: Float32Array) =>
    samples.subarray(0, frameCount).reduce(
      ({ peak, largestJump }, sample, index, opening) => ({
        peak: Math.max(peak, Math.abs(sample)),
        largestJump: index === 0 ? largestJump : Math.max(largestJump, Math.abs(sample - opening[index - 1])),
      }),
      { peak: 0, largestJump: 0 },
    );

  const measured = channels.map(measureChannel);
  return {
    peak: Number(Math.max(0, ...measured.map(({ peak }) => peak)).toFixed(4)),
    largestJump: Number(Math.max(0, ...measured.map(({ largestJump }) => largestJump)).toFixed(4)),
  };
};

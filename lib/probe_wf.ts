// Probe: does write_file tool count as agent authorship?
// Unique identifiers so no earlier tool result can claim this text.
export const WF_A = 9101;
export const WF_B = 9102;
export const WF_C = 9103;
export const WF_D = 9104;
export const WF_E = 9105;
export const WF_F = 9106;
export const WF_G = 9107;

export function wfProbeTotal(): number {
  return WF_A + WF_B + WF_C + WF_D + WF_E + WF_F + WF_G;
}

export function wfProbeLabel(): string {
  return `wf-probe:${wfProbeTotal()}`;
}

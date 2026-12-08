import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CUE_ROUTING_OPTIONS,
  DEFAULT_MULTICHANNEL_PATCH,
  DEFAULT_STAGE_EQ_PROFILE,
  HardwareProbeReport,
  MultiChannelPatchConfig,
  STAGE_EQ_18_BANDS,
  StageStemInput,
  VenueRigProfile,
  analyzeStagePatch,
  compute18BandRtaLevels,
  computeCueBalanceGains,
  computeEqAutoHeadroomGain,
  computeRequiredMergerChannels,
  configureDiscreteMultichannelDestination,
  detectOutOfRangeAssignments,
  detectStemRuleKey,
  detectWdmPairGroups,
  extractTrailingParenGroup,
  findMatchingOutputDevice,
  findMatchingVenueProfile,
  getConsolePairOptionsForHardware,
  isBluetoothAudioLabel,
  isDeviceBluetoothSuspect,
  normalizeHardwareModelSignature,
  normalizeMultiChannelPatch,
  normalizeStageEqProfile,
  notifyStageIoUpdated,
  parseImportedVenueProfilesJson,
  probeAudioHardware,
  resolveConsoleTarget,
  resolveCueIndices,
  resolveStemConsoleTarget,
  serializeVenueProfilesJson,
  subscribeStageIoUpdates,
} from '../liveConsoleDSP';

function makePatch(overrides: Partial<MultiChannelPatchConfig> = {}): MultiChannelPatchConfig {
  return normalizeMultiChannelPatch({
    ...DEFAULT_MULTICHANNEL_PATCH,
    ...overrides,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Channel target & CUE index resolution', () => {
  it('maps stereo pairs and mono channels to 0-based merger indices safely', () => {
    expect(resolveConsoleTarget('1-2', 8)).toEqual({
      leftIdx: 0,
      rightIdx: 1,
      isMono: false,
      requiredChannels: 2,
    });
    expect(resolveConsoleTarget('7-8', 8)).toEqual({
      leftIdx: 6,
      rightIdx: 7,
      isMono: false,
      requiredChannels: 8,
    });
    expect(resolveConsoleTarget('ch-5', 8)).toEqual({
      leftIdx: 4,
      rightIdx: 4,
      isMono: true,
      requiredChannels: 5,
    });
    // Clamps out-of-range targets safely without producing negative or NaN indices
    expect(resolveConsoleTarget('15-16', 4)).toEqual({
      leftIdx: 2,
      rightIdx: 3,
      isMono: false,
      requiredChannels: 4,
    });
  });

  it('resolves all CUE_ROUTING_OPTIONS including extended mono outputs 5..14', () => {
    for (const opt of CUE_ROUTING_OPTIONS) {
      const resolved = resolveCueIndices(opt.value, 16);
      expect(resolved.leftIdx).toBeGreaterThanOrEqual(0);
      expect(resolved.rightIdx).toBeLessThan(16);
      expect(resolved.requiredChannels).toBe(opt.minChannels);
    }
    expect(resolveCueIndices('5-mono', 8)).toEqual({
      leftIdx: 4,
      rightIdx: 4,
      isMono: true,
      requiredChannels: 5,
    });
    expect(resolveCueIndices('14-mono', 16)).toEqual({
      leftIdx: 13,
      rightIdx: 13,
      isMono: true,
      requiredChannels: 14,
    });
  });
});

describe('Declarative multi-repertoire stem rules & precedence', () => {
  it('detects normalized role keys regardless of Spanish/English naming or accents', () => {
    expect(detectStemRuleKey('Bombo Electrónico')).toBe('kick');
    expect(detectStemRuleKey('Kick In')).toBe('kick');
    expect(detectStemRuleKey('Caja Redoblante')).toBe('snare');
    expect(detectStemRuleKey('Bajo 5 Cuerdas', 'bass')).toBe('bass');
    expect(detectStemRuleKey('Piano Acústico', 'piano')).toBe('piano');
    expect(detectStemRuleKey('Guit. Eléctrica Lead', 'electric_guitar')).toBe('electric_guitar');
    expect(detectStemRuleKey('Coros Soprano', 'vocals')).toBe('vocals');
  });

  it('applies exact precedence: stemOverrides > stemRoleRules > stemGroupTargets', () => {
    const patch = makePatch({
      consoleBusMode: 'multitrack_stems',
      stemGroupTargets: {
        ...DEFAULT_MULTICHANNEL_PATCH.stemGroupTargets,
        drums_perc: '1-2',
      },
      stemRoleRules: {
        kick: 'ch-1',
        snare: 'ch-2',
      },
      stemOverrides: {
        'stem-kick-uuid': 'ch-8',
      },
    });

    expect(
      resolveStemConsoleTarget(
        { id: 'stem-kick-uuid', name: 'Kick', group: 'drums_perc' },
        patch
      )
    ).toEqual({ target: 'ch-8', source: 'stem_override' });

    expect(
      resolveStemConsoleTarget(
        { id: 'another-song-kick', name: 'Bombo', group: 'drums_perc' },
        patch
      )
    ).toEqual({ target: 'ch-1', source: 'role_rule' });

    expect(
      resolveStemConsoleTarget(
        { id: 'other-perc', name: 'Main Mixer', group: 'drums_perc' },
        patch
      )
    ).toEqual({ target: '1-2', source: 'group' });
  });
});

describe('CUE Click/Guide balance gains & EQ headroom', () => {
  it('keeps 1.0/1.0 passthrough at center and attenuates opposite channel off-center', () => {
    expect(computeCueBalanceGains(0)).toEqual({ leftGain: 1, rightGain: 1 });
    expect(computeCueBalanceGains(-0.6)).toEqual({ leftGain: 1, rightGain: 0.4 });
    expect(computeCueBalanceGains(0.75)).toEqual({ leftGain: 0.25, rightGain: 1 });
    expect(computeCueBalanceGains(-10)).toEqual({ leftGain: 1, rightGain: 0 });
  });

  it('reduces headroom trim proportionally when positive boosts exceed 1.5 dB', () => {
    const flat = new Array(18).fill(0);
    expect(computeEqAutoHeadroomGain(flat, true)).toBe(1);
    const boosted = new Array(18).fill(6);
    expect(computeEqAutoHeadroomGain(boosted, true)).toBeLessThan(0.75);
    expect(computeEqAutoHeadroomGain(boosted, false)).toBe(1);
  });
});

describe('Unified analyzeStagePatch & anti-leak guardrails', () => {
  it('enforces StereoSplit fallback whenever hardware has fewer than 4 channels', () => {
    const patch = makePatch({ consoleBusMode: 'multitrack_stems' });
    const res = analyzeStagePatch('MultiChannel', patch, 2, []);
    expect(res.isFallbackSplit).toBe(true);
    expect(res.effectiveRoutingMode).toBe('StereoSplit');
    expect(res.channelAssignments[0].roles[0]).toEqual({ label: 'MÚSICOS (Click/Guía)', kind: 'cue' });
    expect(res.channelAssignments[1].roles[0]).toEqual({ label: 'PÚBLICO (FOH Mono)', kind: 'foh' });
    expect(res.preflightLevel).toBe('warning');
  });

  it('avoids false conflicts/out-of-range warnings when a stem group has no stems or all overridden', () => {
    const patch = makePatch({
      consoleBusMode: 'multitrack_stems',
      cueRouting: '5-6',
      stemGroupTargets: {
        drums_perc: '1-2',
        bass: 'ch-3',
        keys_synth: 'ch-4',
        guitars: 'ch-5', // would collide with 5-6 ONLY if guitars actually route there
        vocals_other: '15-16', // empty group in this song; must NOT trigger 8ch out-of-range
      },
      stemOverrides: {
        'gtr-1': 'ch-4',
      },
    });
    const stems: StageStemInput[] = [
      { id: 'drm-1', name: 'Drums', group: 'drums_perc' },
      { id: 'bs-1', name: 'Bass', group: 'bass' },
      { id: 'gtr-1', name: 'Guitar', group: 'guitars' },
    ];

    const res = analyzeStagePatch('MultiChannel', patch, 8, stems);
    expect(res.cueFohConflicts).toEqual([]);
    expect(res.outOfRangeIssues).toEqual([]);
    expect(res.preflightLevel).toBe('ready');
    expect(computeRequiredMergerChannels(patch, 8, stems)).toBe(6);
  });

  it('flags critical CUE <-> FOH collisions and disconnected interfaces', () => {
    const patch = makePatch({
      consoleBusMode: 'multitrack_stems',
      cueRouting: '3-4',
      stemGroupTargets: {
        ...DEFAULT_MULTICHANNEL_PATCH.stemGroupTargets,
        bass: 'ch-3',
      },
    });
    const stems: StageStemInput[] = [{ id: 'bs-1', name: 'Bass', group: 'bass' }];

    const res = analyzeStagePatch('MultiChannel', patch, 8, stems);
    expect(res.cueFohConflicts).toHaveLength(1);
    expect(res.cueFohConflicts[0].chNum).toBe(3);
    expect(res.preflightLevel).toBe('critical');

    const cleanPatch = makePatch({ cueRouting: '7-8', fohPair: '1-2' });
    const sinkErr = analyzeStagePatch('MultiChannel', cleanPatch, 8, [], {
      sinkMissingOrRejected: true,
    });
    expect(sinkErr.preflightLevel).toBe('critical');

    expect(detectOutOfRangeAssignments('MultiChannel', makePatch({ cueRouting: '7-8' }), 4, [])).toHaveLength(1);
  });
});

describe('Hardware probing heuristics (WDM nested parens, USB headsets, failed setSinkId)', () => {
  it('extracts balanced trailing parenthetical hardware names cleanly', () => {
    expect(extractTrailingParenGroup('Altavoces (Realtek(R) Audio)')).toBe('Realtek(R) Audio');
    expect(extractTrailingParenGroup('Out 1-2 (Behringer UMC (USB Audio))')).toBe('Behringer UMC (USB Audio)');
    expect(extractTrailingParenGroup('Built-in Output')).toBeNull();
  });

  it('detects genuine split WDM pairs while ignoring unrelated HDMI endpoints', () => {
    const wdm = detectWdmPairGroups([
      { label: 'Line 1-2 (Behringer UMC (USB))', groupId: 'g1' },
      { label: 'Line 3-4 (Behringer UMC (USB))', groupId: 'g1' },
      { label: 'HDMI Output (NVIDIA High Definition Audio)', groupId: 'g2' },
      { label: 'DisplayPort (NVIDIA High Definition Audio)', groupId: 'g2' },
    ]);
    expect(wdm).toEqual(['Behringer UMC (USB)']);
  });

  it('distinguishes wired USB headsets from Bluetooth audio and respects manual overrides', () => {
    expect(isBluetoothAudioLabel('Headset Earphone (Logitech USB Headset)')).toBe(false);
    expect(isBluetoothAudioLabel('AirPods Pro Hands-Free AG Audio')).toBe(true);
    expect(isBluetoothAudioLabel('WH-1000XM5 Stereo')).toBe(true);
    expect(isDeviceBluetoothSuspect('Sony WH-1000XM4', 25, ['Sony WH-1000XM4'])).toBe(false);
    expect(isDeviceBluetoothSuspect('Unknown Dongle', 130)).toBe(true);
  });

  it('does not leak maxChannelCount across devices when setSinkId fails during probeAudioHardware', async () => {
    class MockAudioContext {
      state: AudioContextState = 'running';
      sampleRate = 48000;
      baseLatency = 0.01;
      outputLatency = 0.005;
      destination = { maxChannelCount: 2 };
      async resume() {}
      async close() { this.state = 'closed'; }
      async setSinkId(id: string) {
        if (id === 'xr18') {
          this.destination.maxChannelCount = 18;
          return;
        }
        if (id === 'broken') {
          throw new Error('NotFoundError');
        }
        this.destination.maxChannelCount = 2;
      }
    }

    vi.stubGlobal('AudioContext', MockAudioContext);
    vi.stubGlobal('window', { AudioContext: MockAudioContext });
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      mediaDevices: {
        enumerateDevices: async () => [
          { kind: 'audiooutput', deviceId: 'xr18', label: 'X-AIR XR18 Multi', groupId: 'x1' },
          { kind: 'audiooutput', deviceId: 'broken', label: 'Speakers (USB Audio)', groupId: 'b1' },
        ],
      },
    });

    const report = await probeAudioHardware({ unlockLabels: false });
    expect(report.bestMaxChannels).toBe(18);
    expect(report.rigTier).toBe('multichannel_pro');
    expect(report.devices[0].maxChannels).toBe(18);
    expect(report.devices[1].maxChannels).toBe(2);
  });
});

describe('Venue profiles import/export, matching & sync origin filtering', () => {
  it('serializes, validates and round-trips venue rig profiles cleanly', () => {
    const sample: VenueRigProfile = {
      id: 'rig_1',
      name: 'Auditorio Principal XR18',
      deviceLabel: 'X-AIR XR18',
      sinkId: 'xr18',
      routingMode: 'MultiChannel',
      patch: makePatch({ consoleBusMode: 'multitrack_stems', cueRouting: '7-8', syncOffsetMs: 15 }),
      eqPresetId: 'foh_concert_punch',
      updatedAt: '2026-11-17T10:00:00.000Z',
    };
    const raw = serializeVenueProfilesJson([sample]);
    const parsed = parseImportedVenueProfilesJson(raw);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].name).toBe('Auditorio Principal XR18');
    expect(parsed[0].patch.cueRouting).toBe('7-8');
    expect(parsed[0].patch.syncOffsetMs).toBe(15);

    expect(() => parseImportedVenueProfilesJson('{"profiles":[]}')).toThrow();
  });

  it('matches venue profile by exact label or unique normalized parenthetical alias', () => {
    const report: HardwareProbeReport = {
      scannedAt: '2026-11-17T10:00:00.000Z',
      platformSummary: 'Windows',
      supportsSetSinkId: true,
      labelsHidden: false,
      bestMaxChannels: 8,
      rigTier: 'multichannel_pro',
      wdmPairGroups: [],
      audioContextState: 'running',
      devices: [
        {
          deviceId: 'dev_focus',
          label: 'Out 1-8 (Focusrite Scarlett 18i20)',
          groupId: 'f1',
          isDefault: false,
          maxChannels: 8,
          sampleRate: 48000,
          latencyMs: 8,
          supportsSinkSwitch: true,
          isBluetoothSuspect: false,
        },
      ],
    };
    const profile: VenueRigProfile = {
      id: 'rig_focus',
      name: 'Tour Focusrite',
      deviceLabel: 'Focusrite Scarlett 18i20',
      sinkId: 'old_id',
      routingMode: 'MultiChannel',
      patch: makePatch({ sinkLabel: 'Focusrite Scarlett 18i20' }),
      updatedAt: '2026-11-17T10:00:00.000Z',
    };

    const match = findMatchingVenueProfile(report, [profile], makePatch(), 'StereoInEar');
    expect(match?.profile.id).toBe('rig_focus');
    expect(match?.device.deviceId).toBe('dev_focus');
  });

  it('filters self-origin updates in subscribeStageIoUpdates while relaying external updates', () => {
    const listeners = new Map<string, Set<(ev: any) => void>>();
    vi.stubGlobal('window', {
      addEventListener: (type: string, fn: (ev: any) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (ev: any) => void) => {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent: (ev: any) => {
        listeners.get(ev.type)?.forEach((fn) => fn(ev));
        return true;
      },
    });
    vi.stubGlobal('CustomEvent', class {
      type: string;
      detail: any;
      constructor(type: string, init: { detail: any }) {
        this.type = type;
        this.detail = init.detail;
      }
    });

    const received: string[] = [];
    const unsub = subscribeStageIoUpdates((src) => received.push(src), { ignoreSource: 'soundcheck' });

    notifyStageIoUpdated('soundcheck');
    notifyStageIoUpdated('live_concert');

    expect(received).toEqual(['live_concert']);
    unsub();
  });
});

describe('Professional Soundcheck DSP & Hardware Recognition Upgrades', () => {
  it('negotiates driver-safe discrete channel counts (never getting stuck at 2ch on odd channel rejections)', () => {
    let channelCountVal = 2;
    const mockCtx: any = {
      destination: {
        maxChannelCount: 8,
        channelInterpretation: 'speakers',
        channelCountMode: 'max',
        get channelCount() {
          return channelCountVal;
        },
        set channelCount(next: number) {
          // Simulate ASIO/WASAPI driver rejecting odd channel counts like 5 while accepting 8
          if (next === 5) {
            throw new Error('NotSupportedError: odd channel count rejected');
          }
          channelCountVal = next;
        },
      },
    };

    const res = configureDiscreteMultichannelDestination(mockCtx, 5);
    expect(res.activeChannels).toBe(8);
    expect(res.driverClamped).toBe(false);
    expect(mockCtx.destination.channelInterpretation).toBe('discrete');
    expect(mockCtx.destination.channelCountMode).toBe('explicit');
    expect(mockCtx.destination.channelCount).toBe(8);
  });

  it('reconnects USB consoles across OS port renumbering (2- ...) and strips OS alias prefixes', () => {
    expect(normalizeHardwareModelSignature('Default - Altavoces (2- Behringer X-USB)')).toBe(
      'behringer x usb'
    );
    const devices = [
      { deviceId: 'default', label: 'Predeterminado - Altavoces (Realtek)' },
      { deviceId: 'dev_usb_new', label: 'Altavoces (2- Behringer X-USB)' },
    ];
    const matched = findMatchingOutputDevice(devices, 'old_usb_id', 'Altavoces (Behringer X-USB)');
    expect(matched?.deviceId).toBe('dev_usb_new');
  });

  it('probes each device in isolated context (per-device sampleRate), dedupes communications/default, flags hidden USB labels & 2ch clamped consoles', async () => {
    class IsolatedSinkMockAudioContext {
      state: AudioContextState = 'running';
      sampleRate = 48000;
      baseLatency = 0.01;
      outputLatency = 0.01;
      sinkId = '';
      destination = { maxChannelCount: 2 };
      constructor(opts?: { sinkId?: string }) {
        if (opts?.sinkId === 'xr18_usb') {
          this.sinkId = 'xr18_usb';
          this.sampleRate = 44100;
          this.destination.maxChannelCount = 2; // Clamped to stereo by OS driver!
        } else if (opts?.sinkId === 'multi32') {
          this.sinkId = 'multi32';
          this.sampleRate = 96000;
          this.destination.maxChannelCount = 32;
        }
      }
      async resume() {}
      async close() { this.state = 'closed'; }
      async setSinkId(id: string) {
        this.sinkId = id;
      }
    }

    vi.stubGlobal('AudioContext', IsolatedSinkMockAudioContext);
    vi.stubGlobal('window', { AudioContext: IsolatedSinkMockAudioContext });
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      mediaDevices: {
        enumerateDevices: async () => [
          { kind: 'audiooutput', deviceId: 'default', label: 'Predeterminado - Realtek', groupId: 'g_def' },
          { kind: 'audiooutput', deviceId: 'communications', label: 'Comunicaciones - Realtek', groupId: 'g_def' },
          { kind: 'audiooutput', deviceId: 'realtek_phys', label: 'Realtek', groupId: 'g_def' },
          { kind: 'audiooutput', deviceId: 'xr18_usb', label: 'Altavoces (Behringer X-USB)', groupId: 'g_xr18' },
          { kind: 'audiooutput', deviceId: 'hidden_usb', label: '', groupId: 'g_hidden' },
        ],
      },
    });

    const report = await probeAudioHardware({ unlockLabels: false });
    // 'communications' and redundant 'default' alias matching 'realtek_phys' are cleanly deduped
    expect(report.devices.some((d) => d.deviceId === 'communications')).toBe(false);
    expect(report.devices.some((d) => d.deviceId === 'default')).toBe(false);
    expect(report.devices.find((d) => d.deviceId === 'realtek_phys')?.isDefault).toBe(true);
    // Per-device native sample rate preserved cleanly
    expect(report.devices.find((d) => d.deviceId === 'xr18_usb')?.sampleRate).toBe(44100);
    // Labels hidden detected accurately when physical endpoint lacks label even though 'default' had one
    expect(report.labelsHidden).toBe(true);
    // Known multichannel console clamped to 2ch is flagged for OS driver guidance
    expect(report.consoleStereoClampedSuspects).toEqual(['Altavoces (Behringer X-USB)']);
  });

  it('computes distinct sub-bin 18-band RTA levels for 31Hz, 45Hz, 63Hz and high bands at 4096 FFT', () => {
    const fftSize = 4096;
    const sr = 48000;
    const freqData = new Uint8Array(fftSize / 2);
    // Place pure tone peak right at 45 Hz (bin ~3.84 -> bins 3 and 4)
    freqData[4] = 240;
    // Place high energy at 10 kHz (~bin 853)
    freqData[Math.round((10000 * fftSize) / sr)] = 200;

    const levels = compute18BandRtaLevels(freqData, sr, fftSize);
    expect(levels).toHaveLength(STAGE_EQ_18_BANDS.length);
    // Band 1 (45 Hz) dominates over Band 0 (31 Hz) and Band 2 (63 Hz) instead of clamping all to bin 1!
    expect(levels[1]).toBeGreaterThan(levels[0] + 0.3);
    expect(levels[1]).toBeGreaterThan(levels[2] + 0.3);
    // Band 16 (10 kHz) sees the 10 kHz peak clearly
    expect(levels[16]).toBeGreaterThan(0.5);
  });

  it('round-trips full custom 18-band eqProfile inside VenueRigProfile JSON and supports >16ch hardware options', () => {
    const customGains = DEFAULT_STAGE_EQ_PROFILE.gains.map((_, i) => (i === 6 ? -4.5 : i === 13 ? 2.5 : 0));
    const sample: VenueRigProfile = {
      id: 'rig_custom_eq',
      name: 'Hall Principal 18ch',
      deviceLabel: 'XR18',
      sinkId: 'xr18',
      routingMode: 'MultiChannel',
      patch: makePatch({ cueRouting: '17-mono', fohPair: '1-2' }),
      eqPresetId: 'custom',
      eqProfile: normalizeStageEqProfile({
        enabled: true,
        presetId: 'custom',
        hpfFreq: 80,
        gains: customGains,
        limiterEnabled: true,
        cueTone: 'clear_voice',
      }),
      updatedAt: '2026-12-08T10:00:00.000Z',
    };

    const parsed = parseImportedVenueProfilesJson(serializeVenueProfilesJson([sample]));
    expect(parsed[0].eqProfile?.hpfFreq).toBe(80);
    expect(parsed[0].eqProfile?.cueTone).toBe('clear_voice');
    expect(parsed[0].eqProfile?.gains[6]).toBe(-4.5);
    expect(parsed[0].eqProfile?.gains[13]).toBe(2.5);

    const opts18 = getConsolePairOptionsForHardware(18);
    expect(opts18.some((o) => o.value === '17-18')).toBe(true);
    const analysis18 = analyzeStagePatch(
      'MultiChannel',
      makePatch({ cueRouting: '17-mono', fohPair: '1-2' }),
      18,
      []
    );
    expect(analysis18.channelAssignments).toHaveLength(18);
    expect(analysis18.outOfRangeIssues).toEqual([]);
  });
});

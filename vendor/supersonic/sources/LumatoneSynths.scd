// Every SynthDef independently rejects unsupported 20 Hz-16 kHz requests,
// bounds derived delays and filters, and sanitizes its final audio. This
// protects direct OSC/MIDI callers as well as Hexatone's browser-side guard.

SynthDef(\pluck, { |freq, transpose=1, bend=1,
	on_vel=64, off_vel=64, expressionY=0, pressure=0, gate=0, vol=0,
	quick_release=0, quick_release_time=0.1|

	// Preserve original DSP ranges behind normalized expression controls.
	var mod = expressionY + 1, filter = pressure + 1;
	var e, f, o, normal_release, effective_release;
	var requested_freq, comparable_freq, safe_freq, safe_bend, pitched_freq, valid_freq, freq_status;
	var shelf_freq, dfm_freq;
	var min_note_hz = 20;
	var max_note_hz = 16000;
	var min_filter_hz = 20;
	var max_filter_hz = SampleRate.ir * 0.45;

	requested_freq = freq * transpose;
	freq_status = CheckBadValues.kr(requested_freq, id: 100, post: 0);
	comparable_freq = Sanitize.kr(requested_freq, 0);
	safe_freq = Sanitize.kr(requested_freq, 440).clip(min_note_hz, max_note_hz);
	safe_bend = Sanitize.kr(bend, 1).clip(2 ** -8, 2 ** 8); // ±96 semitones, the widest MPE bend
	pitched_freq = (safe_freq * safe_bend).clip(min_note_hz, max_note_hz);
	valid_freq = (freq_status < 1)
		* (comparable_freq >= min_note_hz)
		* (comparable_freq <= max_note_hz);
	off_vel = off_vel.linlin(0, 127, 0.1, 1);
	// Envelopes
	e = EnvGen.ar(Env(levels: [1, 1, 0.75, 0], times: [0.5, 1.5, 3], curve: 'sin'), doneAction: Done.freeSelf);
	normal_release = 0.05 + (off_vel * 3);
	effective_release = normal_release.blend(quick_release_time.max(0.001), quick_release.clip(0, 1));
	f = EnvGen.ar(Env.asr(attackTime: 0.00001, sustainLevel: 1.0, releaseTime: effective_release, curve: 'sin'), gate + Impulse.kr(0), doneAction: Done.freeSelf);
	// Noise Input
	o = Mix([
		WhiteNoise.ar(1) * on_vel.bilin(50, 0, 127, 0.85, 0.5, 1),
		BrownNoise.ar(1) * on_vel.bilin(50, 0, 127, 0.5, 0.85, 0.25) * safe_freq.explin(65, 4224, 0.5, 0)
	]);
	// Karplus-Strong
	o = Pluck.ar(
		in: o,
		trig: Impulse.ar(0),
		maxdelaytime: 1 / min_note_hz,
		delaytime: 1 / pitched_freq.lag(0.05),
		decaytime: on_vel.linlin(0, 127, 1, 8),
		coef: safe_freq.cpsmidi.linlin(45, 127, 1.5, 0.002) * on_vel.linlin(0, 127, 1, 0.4) * mod.explin(1, 2, 0.65, -0.038)
	);
	// Filtering
	shelf_freq = (2000 * ((safe_freq / 330.0) ** 0.65)).clip(min_filter_hz, max_filter_hz);
	dfm_freq = (safe_freq * 19 * ((330.0 / safe_freq) ** 0.35)).clip(min_filter_hz, max_filter_hz);
	o = BHiShelf.ar(o, shelf_freq, 0.85, -16);
	o = DFM1.ar(o, dfm_freq, 0.1, 1.0, 0.0, 0.0003, 0.6);
	o = LeakDC.ar(o);
	// Amplitude and Output
	o = o * 0.5 * on_vel.linexp(0, 127, 0.1, 1.5) * safe_freq.cpsmidi.linlin(60, 96, 1, 0.75) * e * f * Lag2.kr(vol * mod.linexp(1, 2, 1.075, 0.75), 0.3);
	o = Sanitize.ar(o * valid_freq, 0);

	Out.ar(0, o!2);
}).add.postln;


SynthDef(\string, { |freq, transpose=1, bend=1,
	on_vel=64, off_vel=64, expressionY=0, pressure=0, gate=0, vol=0,
	quick_release=0, quick_release_time=0.1, retrigger_mode=0|

	// Preserve original DSP ranges behind normalized expression controls.
	var mod = expressionY + 1, filter = pressure + 1;
	var e, f, o, amp, normal_release, effective_release, articulation_trigger, held_mode;
	var cycle_times, cycle_env, cycle_start, cycle_count, cycle_gain;
	var requested_freq, comparable_freq, safe_freq, safe_bend, pitched_freq, valid_freq, freq_status;
	var min_note_hz = 20;
	var max_note_hz = 16000;
	var min_filter_hz = 20;
	var max_filter_hz = SampleRate.ir * 0.45;

	requested_freq = freq * transpose;
	freq_status = CheckBadValues.kr(requested_freq, id: 110, post: 0);
	comparable_freq = Sanitize.kr(requested_freq, 0);
	safe_freq = Sanitize.kr(requested_freq, 440).clip(min_note_hz, max_note_hz);
	safe_bend = Sanitize.kr(bend, 1).clip(2 ** -8, 2 ** 8); // ±96 semitones, the widest MPE bend
	pitched_freq = (safe_freq * safe_bend).clip(min_note_hz, max_note_hz);
	valid_freq = (freq_status < 1)
		* (comparable_freq >= min_note_hz)
		* (comparable_freq <= max_note_hz);
	amp = on_vel.linexp(0, 127, 0.2, 1);
	off_vel = off_vel.linlin(0, 127, 1, 0.2);

	normal_release = 0.5 + (off_vel * 3);
	effective_release = normal_release.blend(quick_release_time.max(0.001), quick_release.clip(0, 1));
	held_mode = retrigger_mode.clip(0, 1);
	f = EnvGen.ar(Env.asr(attackTime: 0.001, sustainLevel: 1.0, releaseTime: effective_release, curve:'sin'), gate + Impulse.kr(0), doneAction: Done.freeSelf);
	// Recurring articulations are sequenced at demand rate, without
	// LocalIn/LocalOut feedback, so the definition works in every SynthDef
	// version (SuperSonic 0.105 ignores LocalIn in versions 1 and 2).
	// Each cycle is attack, hold, release, a pause, and a 20 ms re-arm step.
	// The first excitation uses the live attack; cycle n crossfades its times
	// from the first shape (w = 0) to the fourth (w = 1), then repeats it.
	// Independent random streams per node/layer keep held chords asynchronous.
	cycle_times = [0, 1/3, 2/3, 1].collect { |w|
		[
			(on_vel.linexp(0, 127, 2.5, 1) * (1 - w)) + (Dwhite(3, 6) * w),
			(Dwhite(1, 2) * (1 - w)) + (Dwhite(1, 3) * w),
			(Dwhite(1, 2.5) * off_vel * (1 - w)) + (Dwhite(3, 6) * w),
			Dwhite(1, 4) * w.linlin(0, 1, 0.125, 1),
			0.02
		]
	}.flatten;
	// Levels after the first are segment end levels: the pause steps to -1 so
	// its end can be detected exactly, and the re-arm step returns to 0.
	// The re-arm step must last at least two control periods: DemandEnvGen
	// turns shorter steps into linear ramps that overshoot 0, so the next
	// attack would start mid-level (browser engines use 128-sample blocks).
	cycle_env = DemandEnvGen.kr(
		Dseq([0, Dseq([1, 1, 0, -1, 0], inf)]),
		Dswitch1(cycle_times, Dseq([Dseries(0, 1, 15), Dseq((15..19), inf)])),
		Dseq([3, 3, 3, 0, 0], inf)
	);
	cycle_start = HPZ1.kr(cycle_env < -0.5) < 0;
	articulation_trigger = Impulse.kr(0) + cycle_start;
	cycle_count = PulseCount.kr(articulation_trigger);
	// Later cycles sound only in held mode, and only if the key was still held
	// when they began; a cycle already sounding finishes under the release.
	cycle_gain = Select.kr(cycle_count > 1, [1, Latch.kr((gate > 0) * held_mode, cycle_start)]);
	e = cycle_env.max(0) * cycle_gain;

	o = WhiteNoise.ar(1);
	o = Pluck.ar(
		in: o,
		trig: K2A.ar(articulation_trigger * cycle_gain),
		maxdelaytime: 1 / min_note_hz,
		delaytime: 1 / pitched_freq.lag(0.05),
		decaytime: 1 + (on_vel.linlin(0,127,20,1) * 19),
		coef: safe_freq.explin(110, 3300, 0.08 * Lag2.kr(mod.linexp(1, 2, 3, 0.08), 0.03), 0.004)
	);

	o = BHiShelf.ar(o, 2000, 2, -16);
	o = BHiPass.ar(o, (safe_freq * 0.9).clip(min_filter_hz, max_filter_hz));
	o = LeakDC.ar(o);

	o = o * Lag2.kr(amp * vol * on_vel.linexp(0, 127, 0.15, 1.0) * safe_freq.explin(88, 1100, 0.1, 1) * mod.linexp(1, 2, 1.0, 0.16), 0.2) * e * f;
	o = Sanitize.ar(o * valid_freq, 0);

	Out.ar(0, o!2);
}).add.postln;


SynthDef(\formant_array, { |freq, transpose=1, bend=1,
	formant_freq = #[1, 1, 1, 1, 1],
	formant_reso = #[1, 1, 1, 1, 1],
	formant_amp = #[1, 1, 1, 1, 1],
	on_vel=64, off_vel=64, expressionY=0, pressure=0, gate=0, vol=0,
	quick_release=0, quick_release_time=0.1, retrigger_mode=0|

	// Preserve original DSP ranges behind normalized expression controls.
	var mod = expressionY + 1, filter = pressure + 1;
	var e, f, o, amp, normal_release, effective_release, articulation_trigger, held_mode;
	var cycle_times, cycle_env, cycle_start, cycle_end, cycle_gain, free_on_cycle_end = false;
	var vowel_table, vowel_index, cycle_count, repeat_cycle;
	var requested_freq, comparable_freq, safe_freq, safe_bend, pitched_freq, valid_freq, freq_status;
	var body_lpf_freq;
	var min_note_hz = 20;
	var max_note_hz = 16000;
	var min_filter_hz = 20;
	var max_filter_hz = SampleRate.ir * 0.45;

	requested_freq = freq * transpose;
	freq_status = CheckBadValues.kr(requested_freq, id: 120, post: 0);
	comparable_freq = Sanitize.kr(requested_freq, 0);
	safe_freq = Sanitize.kr(requested_freq, 440).clip(min_note_hz, max_note_hz);
	safe_bend = Sanitize.kr(bend, 1).clip(2 ** -8, 2 ** 8); // ±96 semitones, the widest MPE bend
	pitched_freq = (safe_freq * safe_bend).clip(min_note_hz, max_note_hz);
	valid_freq = (freq_status < 1)
		* (comparable_freq >= min_note_hz)
		* (comparable_freq <= max_note_hz);
	formant_freq = Sanitize.kr(formant_freq, 1000).clip(min_filter_hz, max_filter_hz);
	formant_reso = Sanitize.kr(formant_reso, 0.1).clip(0.001, 2);
	formant_amp = Sanitize.kr(formant_amp, 0).clip(0, 2);
	amp = on_vel.linlin(0, 127, 0, 1);
	off_vel = off_vel.linlin(0, 127, 2, 1);

	normal_release = 0.02 + off_vel;
	effective_release = normal_release.blend(quick_release_time.max(0.001), quick_release.clip(0, 1));
	held_mode = retrigger_mode.clip(0, 1);
	f = EnvGen.ar(Env.asr(attackTime: 0.001, sustainLevel: 1.0, releaseTime: effective_release, curve:'sin'), gate + Impulse.kr(0), doneAction: Done.freeSelf);
	// Recurring articulations are sequenced at demand rate, without
	// LocalIn/LocalOut feedback, so the definition works in every SynthDef
	// version (SuperSonic 0.105 ignores LocalIn in versions 1 and 2).
	// Each cycle is attack, decay, a pause, and a 20 ms re-arm step. Cycle n
	// crossfades its times from the first shape (w = 0) to the fourth (w = 1).
	cycle_times = [0, 1/3, 2/3, 1].collect { |w|
		var attack = (Dwhite(1, 4) * (1 - w)) + (Dwhite(4, 8) * w);
		// Later decays crossfade towards the same attack value: duplicate each
		// attack value so the attack and decay segments each pull one copy.
		if (w > 0) { attack = Ddup(2, attack) };
		[attack, (Dwhite(1.2, 2.8) * (1 - w)) + (attack * w), Dwhite(1, 9) * w.linlin(0, 1, 0.125, 1), 0.02]
	}.flatten;
	// Levels after the first are segment end levels: the pause steps to -1 so
	// its start and end can be detected exactly, and the re-arm step returns to 0.
	// The re-arm step must last at least two control periods: DemandEnvGen
	// turns shorter steps into linear ramps that overshoot 0, so the next
	// attack would start mid-level (browser engines use 128-sample blocks).
	cycle_env = DemandEnvGen.kr(
		Dseq([0, Dseq([1, 0, -1, 0], inf)]),
		Dswitch1(cycle_times, Dseq([Dseries(0, 1, 12), Dseq((12..15), inf)])),
		Dseq([3, 3, 0, 0], inf)
	);
	cycle_start = HPZ1.kr(cycle_env < -0.5) < 0;
	cycle_end = HPZ1.kr(cycle_env < -0.5) > 0;
	articulation_trigger = Impulse.kr(0) + cycle_start;
	cycle_count = PulseCount.kr(articulation_trigger);
	// Later cycles sound only in held mode, and only if the key was still held
	// when they began; a cycle already sounding finishes under the release.
	cycle_gain = Select.kr(cycle_count > 1, [1, Latch.kr((gate > 0) * held_mode, cycle_start)]);
	// tools/supersonic/compile.scd enables this for the browser build: without
	// held mode the node frees itself when its articulation ends.
	if (free_on_cycle_end) { FreeSelf.kr(cycle_end * (1 - held_mode)) };
	// FormantTable is expanded by sclang into constants; no browser Quark needed.
	vowel_table = FormantTable.keys.asArray.sort.collect { |key| FormantTable.get(key) };
	repeat_cycle = cycle_count > 1;
	vowel_index = TIRand.kr(0, vowel_table.size - 1, articulation_trigger);
	formant_freq = Array.fill(5, { |i| Select.kr(repeat_cycle, [formant_freq[i], Select.kr(vowel_index, vowel_table.collect { |v| v[0][i] })]) });
	formant_amp = Array.fill(5, { |i| Select.kr(repeat_cycle, [formant_amp[i], Select.kr(vowel_index, vowel_table.collect { |v| v[1][i] })]) });
	formant_reso = Array.fill(5, { |i| Select.kr(repeat_cycle, [formant_reso[i], Select.kr(vowel_index, vowel_table.collect { |v| v[2][i] })]) });
	e = cycle_env.max(0) * cycle_gain;
	o = Saw.ar(pitched_freq.lag(0.05));

	o = Mix.new(BBandPass.ar(o, formant_freq, formant_reso, formant_amp));
	body_lpf_freq = (Lag2.kr(650 * mod.expexp(1, 2, 1, 1.65), 0.5) * safe_freq.explin(27.5, 110, 0.25, 1)).clip(min_filter_hz, max_filter_hz);
	o = BLowPass.ar(o, body_lpf_freq);
	o = BPeakEQ.ar(o, safe_freq.clip(min_filter_hz, max_filter_hz), 1, -16);
	o = HPF.ar(o, safe_freq.clip(min_filter_hz, max_filter_hz));
	o = LeakDC.ar(o);

	o = o * e * f * 3 * Lag2.kr(amp * vol, 0.4) * filter.explin(1, 2, 1, 1.4).lag2(0.04);
	o = Sanitize.ar(o * valid_freq, 0);

	Out.ar(0, o!2);
}).add.postln;

SynthDef(\formant, { |freq, transpose=1, bend=1,
	ff0=800, ff1=1150, ff2=2900, ff3=3900, ff4=4950,
	fr0=0.1, fr1=0.078, fr2=0.041, fr3=0.033, fr4=0.028,
	fa0=1.0, fa1=0.5,   fa2=0.025, fa3=0.1,  fa4=0.003,
	on_vel=64, off_vel=64, expressionY=0, pressure=0, gate=0, vol=0,
	quick_release=0, quick_release_time=0.1, retrigger_mode=0|

	// Preserve original DSP ranges behind normalized expression controls.
	var mod = expressionY + 1, filter = pressure + 1;
	var e, f, o, amp, normal_release, effective_release, articulation_trigger, held_mode;
	var cycle_times, cycle_env, cycle_start, cycle_end, cycle_gain, free_on_cycle_end = false;
	var vowel_table, vowel_index, cycle_count, repeat_cycle;
	var requested_freq, comparable_freq, safe_freq, safe_bend, pitched_freq, valid_freq, freq_status;
	var body_lpf_freq, safe_formants, safe_formant_reso, safe_formant_amp;
	var min_note_hz = 20;
	var max_note_hz = 16000;
	var min_filter_hz = 20;
	var max_filter_hz = SampleRate.ir * 0.45;

	requested_freq = freq * transpose;
	freq_status = CheckBadValues.kr(requested_freq, id: 130, post: 0);
	comparable_freq = Sanitize.kr(requested_freq, 0);
	safe_freq = Sanitize.kr(requested_freq, 440).clip(min_note_hz, max_note_hz);
	safe_bend = Sanitize.kr(bend, 1).clip(2 ** -8, 2 ** 8); // ±96 semitones, the widest MPE bend
	pitched_freq = (safe_freq * safe_bend).clip(min_note_hz, max_note_hz);
	valid_freq = (freq_status < 1)
		* (comparable_freq >= min_note_hz)
		* (comparable_freq <= max_note_hz);
	safe_formants = [ff0, ff1, ff2, ff3, ff4].collect { |value|
		Sanitize.kr(value, 1000).clip(min_filter_hz, max_filter_hz)
	};
	safe_formant_reso = Sanitize.kr([fr0, fr1, fr2, fr3, fr4], 0.1).clip(0.001, 2);
	safe_formant_amp = Sanitize.kr([fa0, fa1, fa2, fa3, fa4], 0).clip(0, 2);
	amp = on_vel.linlin(0, 127, 0, 1);
	off_vel = off_vel.linlin(0, 127, 2, 1);

	normal_release = 0.02 + off_vel;
	effective_release = normal_release.blend(quick_release_time.max(0.001), quick_release.clip(0, 1));
	held_mode = retrigger_mode.clip(0, 1);
	f = EnvGen.ar(Env.asr(attackTime: 0.001, sustainLevel: 1.0, releaseTime: effective_release, curve:'sin'), gate + Impulse.kr(0), doneAction: Done.freeSelf);
	// Recurring articulations are sequenced at demand rate, without
	// LocalIn/LocalOut feedback, so the definition works in every SynthDef
	// version (SuperSonic 0.105 ignores LocalIn in versions 1 and 2).
	// Each cycle is attack, decay, a pause, and a 20 ms re-arm step. Cycle n
	// crossfades its times from the first shape (w = 0) to the fourth (w = 1).
	cycle_times = [0, 1/3, 2/3, 1].collect { |w|
		var attack = (Dwhite(1, 4) * (1 - w)) + (Dwhite(4, 8) * w);
		// Later decays crossfade towards the same attack value: duplicate each
		// attack value so the attack and decay segments each pull one copy.
		if (w > 0) { attack = Ddup(2, attack) };
		[attack, (Dwhite(1.2, 2.8) * (1 - w)) + (attack * w), Dwhite(1, 9) * w.linlin(0, 1, 0.125, 1), 0.02]
	}.flatten;
	// Levels after the first are segment end levels: the pause steps to -1 so
	// its start and end can be detected exactly, and the re-arm step returns to 0.
	// The re-arm step must last at least two control periods: DemandEnvGen
	// turns shorter steps into linear ramps that overshoot 0, so the next
	// attack would start mid-level (browser engines use 128-sample blocks).
	cycle_env = DemandEnvGen.kr(
		Dseq([0, Dseq([1, 0, -1, 0], inf)]),
		Dswitch1(cycle_times, Dseq([Dseries(0, 1, 12), Dseq((12..15), inf)])),
		Dseq([3, 3, 0, 0], inf)
	);
	cycle_start = HPZ1.kr(cycle_env < -0.5) < 0;
	cycle_end = HPZ1.kr(cycle_env < -0.5) > 0;
	articulation_trigger = Impulse.kr(0) + cycle_start;
	cycle_count = PulseCount.kr(articulation_trigger);
	// Later cycles sound only in held mode, and only if the key was still held
	// when they began; a cycle already sounding finishes under the release.
	cycle_gain = Select.kr(cycle_count > 1, [1, Latch.kr((gate > 0) * held_mode, cycle_start)]);
	// tools/supersonic/compile.scd enables this for the browser build: without
	// held mode the node frees itself when its articulation ends.
	if (free_on_cycle_end) { FreeSelf.kr(cycle_end * (1 - held_mode)) };
	vowel_table = FormantTable.keys.asArray.sort.collect { |key| FormantTable.get(key) };
	repeat_cycle = cycle_count > 1;
	vowel_index = TIRand.kr(0, vowel_table.size - 1, articulation_trigger);
	safe_formants = Array.fill(5, { |i| Select.kr(repeat_cycle, [safe_formants[i], Select.kr(vowel_index, vowel_table.collect { |v| v[0][i] })]) });
	safe_formant_amp = Array.fill(5, { |i| Select.kr(repeat_cycle, [safe_formant_amp[i], Select.kr(vowel_index, vowel_table.collect { |v| v[1][i] })]) });
	safe_formant_reso = Array.fill(5, { |i| Select.kr(repeat_cycle, [safe_formant_reso[i], Select.kr(vowel_index, vowel_table.collect { |v| v[2][i] })]) });
	e = cycle_env.max(0) * cycle_gain;
	o = Saw.ar(pitched_freq.lag(0.05));

	o = Mix.new(BBandPass.ar(o, safe_formants, safe_formant_reso, safe_formant_amp));
	body_lpf_freq = (Lag2.kr(650 * mod.expexp(1, 2, 1, 1.65), 0.5) * safe_freq.explin(27.5, 110, 0.25, 1)).clip(min_filter_hz, max_filter_hz);
	o = BLowPass.ar(o, body_lpf_freq);
	o = BPeakEQ.ar(o, safe_freq.clip(min_filter_hz, max_filter_hz), 1, -16);
	o = HPF.ar(o, safe_freq.clip(min_filter_hz, max_filter_hz));
	o = LeakDC.ar(o);

	o = o * e * f * 3 * Lag2.kr(amp * vol, 0.4) * filter.explin(1, 2, 1, 1.4).lag2(0.04);
	o = Sanitize.ar(o * valid_freq, 0);

	Out.ar(0, o!2);
}).add.postln;


SynthDef(\tone, { |freq, transpose=1, bend=1,
	on_vel=64, off_vel=64, expressionY=0, pressure=0, gate=0, vol=0,
	quick_release=0, quick_release_time=0.1|

	// Preserve original DSP ranges behind normalized expression controls.
	var mod = expressionY + 1, filter = pressure + 1;
	var e, o, p, output, effective_release;
	var requested_freq, comparable_freq, safe_freq, safe_bend, pitched_freq, valid_freq, freq_status;
	var dfm_freq, tone_lpf_freq;
	var min_note_hz = 20;
	var max_note_hz = 16000;
	var min_filter_hz = 20;
	var max_filter_hz = SampleRate.ir * 0.45;
	var attack_time = on_vel.bilin(70, 0, 127, 0.00001, 0.08, 0.000001);
	var rise_time = on_vel.bilin(70, 0, 127, 0.005, 0.7, 0.00005);
	var release_time = off_vel.bilin(70, 0, 127, 0.012, 0.12, 0.0012);
	var sustain_level = on_vel.bilin(70, 0, 127, 1.65, 1.25, 2);

	requested_freq = freq * transpose;
	freq_status = CheckBadValues.kr(requested_freq, id: 140, post: 0);
	comparable_freq = Sanitize.kr(requested_freq, 0);
	safe_freq = Sanitize.kr(requested_freq, 440).clip(min_note_hz, max_note_hz);
	safe_bend = Sanitize.kr(bend, 1).clip(2 ** -8, 2 ** 8); // ±96 semitones, the widest MPE bend
	pitched_freq = (safe_freq * safe_bend).clip(min_note_hz, max_note_hz);
	valid_freq = (freq_status < 1)
		* (comparable_freq >= min_note_hz)
		* (comparable_freq <= max_note_hz);
	effective_release = release_time.blend(quick_release_time.max(0.001), quick_release.clip(0, 1));
	e = EnvGen.ar(Env.adsr(attackTime: attack_time, decayTime: rise_time, sustainLevel: sustain_level, releaseTime: effective_release, peakLevel: 0.5, curve: 0), gate + Impulse.kr(0), doneAction: Done.freeSelf);
	p = SinOsc.ar([1,2,3] * pitched_freq.lag(0.05), mul: [1, 0.25 * mod.expexp(1, 2, 1, 2) * filter.explin(1, 2, 1, 2).lag2(0.04), 0.125 * mod.expexp(1, 2, 1, 4) * filter.explin(1, 2, 1, 4).lag2(0.04)]);

	o = Saw.ar(pitched_freq.lag(0.05));

	dfm_freq = (safe_freq * 3 * mod.linexp(1, 2, 0.9, 2).lag(0.75) * filter.linexp(1, 2, 0.7, 1.33).lag2(0.4)).clip(min_filter_hz, max_filter_hz);
	tone_lpf_freq = (2 * (330.0 ** 0.9) * (safe_freq ** 0.1)).clip(min_filter_hz, max_filter_hz);
	o = DFM1.ar(o, dfm_freq, 0.3);
	o = LPF.ar(o, tone_lpf_freq);
	o = BPeakEQ.ar(o, safe_freq.clip(min_filter_hz, max_filter_hz), 1.2, -26);
	o = BPeakEQ.ar(o, 160, 1.5, -4);
	o = BPeakEQ.ar(o, 800, 1, -2);
	o = HPF.ar(o, 110);

	o = o * e * Lag2.kr(vol, 0.2);
	p = p * 0.025 * e * Lag2.kr(vol, 0.2) * safe_freq.linlin(800, 1400, 0, 1) * filter.explin(1, 2, 1, 1.8).lag2(0.04) * safe_freq.explin(1400, 3300, 1, 0.45) * mod.expexp(1, 2, 1, 0.9).lag(0.35);
	o = o * mod.expexp(1, 2, 1.4, 1.1).lag(0.35) * safe_freq.linlin(1300, 1600, 1, 0) * filter.explin(1, 2, 1, 2).lag2(0.04);

	output = Sanitize.ar(0.4 * (p + o) * valid_freq, 0);
	Out.ar(0, output!2);
}).add.postln;


// Reed: a saw whose DFM1 filter opens as the note speaks, with resonance in
// the bass and a wide dip around the 2nd-4th harmonics for a nasal colour.
// Velocity sets loudness and attack speed, pressure the volume, body and
// (a little) the cutoff, Y (mod wheel) the brightness and the depth of the dip.
SynthDef(\reed, { |freq, transpose=1, bend=1,
	on_vel=64, off_vel=64, expressionY=0, pressure=0, gate=0, vol=0,
	quick_release=0, quick_release_time=0.1|

	// Preserve original DSP ranges behind normalized expression controls.
	var mod = expressionY + 1, filter = pressure + 1;
	var amp_env, filter_env, o, amp, attack_scale, attack_time, pressure_gain, velocity_release, effective_release, sweep_ratio, sweep_power, sweep, settle, mod_cutoff, pressure_body, pressure_shaped, pressure_tone, pressure_target, pressure_change, pressure_slewed;
	var requested_freq, comparable_freq, safe_freq, safe_bend, pitched_freq, valid_freq, freq_status;
	var dfm_freq, lpf_freq, dip_db;
	var min_note_hz = 20;
	var max_note_hz = 16000;
	var min_filter_hz = 20;
	var max_filter_hz = SampleRate.ir * 0.45;
	var eq_freq = { |hz| hz.clip(min_filter_hz, max_filter_hz) };

	requested_freq = freq * transpose;
	freq_status = CheckBadValues.kr(requested_freq, id: 150, post: 0);
	comparable_freq = Sanitize.kr(requested_freq, 0);
	safe_freq = Sanitize.kr(requested_freq, 440).clip(min_note_hz, max_note_hz);
	safe_bend = Sanitize.kr(bend, 1).clip(2 ** -8, 2 ** 8); // ±96 semitones, the widest MPE bend
	pitched_freq = (safe_freq * safe_bend).clip(min_note_hz, max_note_hz);
	valid_freq = (freq_status < 1)
		* (comparable_freq >= min_note_hz)
		* (comparable_freq <= max_note_hz);
	amp = on_vel.bilin(72, 1, 127, 0.6, 0.1, 0.9);
	// Soft notes speak slowly: attacks x3 at velocity 1, x0.52 at 127.
	attack_scale = on_vel.bilin(72, 1, 127, 1, 3, 0.52);
	// The filter opens in 1.6x the amplitude attack at velocity 72 with an
	// ease-in of power 1.6. Loud notes open sooner (1.5x) and more steeply
	// (2.5); soft notes keep pace with their slow attack (0.8x, power 1).
	sweep_ratio = on_vel.bilin(72, 1, 127, 1.6, 0.8, 1.5);
	sweep_power = on_vel.bilin(72, 1, 127, 1.6, 1.0, 2.5);
	attack_time = safe_freq.explin(55, 550, 0.32, 0.18) * attack_scale;
	// Pressure slews like Hexatone's FluidSynth smoothing: a change of size d
	// (0-1) ramps linearly over max(20 ms, 80 ms * d) from the current value.
	// It is then shaped (power 0.7) so light pressure counts: 0.3 acts as
	// 0.43. It adds up to +6 dB, even in dB, plus fuller fundamental and low
	// mids, more drive and a brighter cutoff (below).
	// VarLag restarts the ramp on every change, including changes in adjacent
	// control blocks, so dense controller data glides without steps.
	pressure_target = (filter - 1).clip(0, 1);
	pressure_change = HPZ1.kr(pressure_target).abs * 2;
	// Gate holds each change's duration until the next change: VarLag rescales
	// a running ramp whenever its time input moves.
	pressure_slewed = VarLag.kr(pressure_target,
		Gate.kr((pressure_change * 0.08).max(0.02), pressure_change > 0), 0, \linear);
	pressure_shaped = pressure_slewed ** 0.7;
	pressure_gain = (pressure_shaped * 6).dbamp;
	pressure_body = pressure_shaped;
	// Pressure also lifts the velocity level towards velocity 127's (85% of
	// the way at full pressure), so soft notes can grow nearly as loud.
	amp = amp.blend(0.9, pressure_shaped * 0.85);
	// The filters follow pressure a little later than the volume (~90 ms).
	pressure_tone = Lag2.kr(pressure_shaped, 0.15);

	// Attack 0.32 s (55 Hz) to 0.18 s (550 Hz) at velocity 72, then a swell to 1.8.
	// Release velocity spans 2.5 ms (127, like a bellows stop) to Release Time
	// (1), exponentially. The Release Envelope mix blends this velocity
	// release (0) into the full Release Time for every note (1).
	velocity_release = off_vel.clip(1, 127).linexp(1, 127, quick_release_time.max(0.0025), 0.0025);
	effective_release = velocity_release.blend(quick_release_time.max(0.0025), quick_release.clip(0, 1));
	amp_env = EnvGen.ar(
		Env([0, 1, 1.8, 0], [attack_time, safe_freq.explin(55, 550, 1.5, 0.5), effective_release], 'lin', 2),
		gate + Impulse.kr(0), doneAction: Done.freeSelf);
	// The cutoff opens from 0.1 to 0.9 in sweep_ratio x the amplitude
	// attack, so the note speaks dull and brightens after it, then
	// to 1 over 1.5 s. The opening eases in (slow start, fast finish, in
	// octaves): "fwa". Smoothing over 0.3x the attack (at most 80 ms) rounds
	// both corners.
	sweep = EnvGen.ar(Env([0, 1], [attack_time * sweep_ratio])) ** sweep_power;
	settle = EnvGen.ar(Env([0, 0, 1], [attack_time * sweep_ratio, 1.5], [0, -2]));
	filter_env = 2 ** Lag2.ar(0.1.log2 + (sweep * (0.9.log2 - 0.1.log2)) - (settle * 0.9.log2), (attack_time * 0.3).min(0.08));

	// Low Y is a little darker: both filters x0.85 at Y 0, unchanged at Y 1.
	mod_cutoff = Lag2.kr(mod.linexp(1, 2, 0.85, 1), 0.1);
	o = Saw.ar(pitched_freq.lag(0.05), 0.7);
	// Full pressure raises the DFM1 cutoff x1.8 and the low-pass x1.5.
	dfm_freq = ((safe_freq * safe_freq.explin(55, 550, 12, 8)).clip(55, 17600) * (2 ** (pressure_tone * 1.8.log2)) * filter_env * mod_cutoff)
		.clip(min_filter_hz, max_filter_hz);
	o = DFM1.ar(o, dfm_freq, safe_freq.explin(55, 330, 0.6, 0.1), 1 + (pressure_body * 0.3));
	lpf_freq = (safe_freq * 5 * ((440 / safe_freq) ** 0.66) * mod_cutoff * (2 ** (pressure_tone * 1.5.log2))).clip(min_filter_hz, max_filter_hz);
	o = LPF.ar(o, lpf_freq);

	dip_db = Lag2.kr(mod.linlin(1, 2, -20, -4), 0.1);
	o = BPeakEQ.ar(o, eq_freq.(safe_freq), 1, -5 + (pressure_body * 3));
	o = BPeakEQ.ar(o, eq_freq.(safe_freq * 2.5), 1, dip_db);
	o = BPeakEQ.ar(o, eq_freq.(safe_freq * 4), 1, -5);
	o = BPeakEQ.ar(o, 200, 2, -8 + (pressure_body * 3));
	o = LeakDC.ar(o);

	o = o * AmpCompA.kr(safe_freq, 55, 0.5, 1);
	o = o * amp * pressure_gain * amp_env * Lag2.kr(vol, 0.25) * 0.45;
	o = Sanitize.ar(o * valid_freq, 0);

	Out.ar(0, o!2);
}).add.postln;

postln("Synths loaded !");
"".postln;

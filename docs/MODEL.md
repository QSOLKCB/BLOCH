<!-- SPDX-License-Identifier: MPL-2.0 -->
# BLOCH v1 mathematical and replay contract

## 1. Scope

BLOCH is a deterministic classical trajectory instrument. It represents
pure-state qubit coordinates as unit vectors on \(S^2\), gives each vector a
two-dimensional octahedral lookup-table address, records the resulting path,
and evaluates deterministic return, replay, extrapolation and geometry
witnesses.

The source mathematics and its interpretation are separated:

| Layer | Status |
|---|---|
| Unit-sphere vector arithmetic | Standard finite-dimensional geometry |
| Octahedral sphere/square mapping | Declared reversible coordinate map |
| Reference paths | Authored deterministic scenarios |
| Fixed contraction | Declared `RONIN-ZERO` model |
| Grid size and integer scales | Declared encoding profile |
| Forman / spectral / holonomy analysis | Deterministic diagnostic receivers |
| Sound | Authored audio receiver |
| Physical QEC claim | Excluded |

## 2. Three different objects

For point \(i\) and sequence \(t\), the engine keeps:

\[
r_{i,t}\in S^2
\]

as the reference-manifold point,

\[
e_{i,t}\in T_{r_{i,t}}S^2
\]

as its local tangent deviation, and

\[
s_{i,t}=\exp_{r_{i,t}}(e_{i,t})\in S^2
\]

as the observed point.

The natural zero is

\[
e_{i,t}=0.
\]

This implies \(s_{i,t}=r_{i,t}\). It does not imply
\(s_{i,t}=(0,0,1)\), the north-pole representation of \(|0\rangle\).

This distinction allows the reference point to move through a loop or braid
while its local error coordinate stays identically zero.

## 3. Exponential map

For unit \(r\), tangent \(e\perp r\), and \(\alpha=\lVert e\rVert\):

\[
\exp_r(e)=
\begin{cases}
r, & \alpha=0,\\
\cos(\alpha)r+\dfrac{\sin(\alpha)}{\alpha}e, & \alpha>0.
\end{cases}
\]

The implementation normalizes the result to remove ordinary floating-point
roundoff before quantization.

## 4. Fixed manifold return

When the reference moves from \(r_t\) to \(r_{t+1}\), the prior tangent error
is transported along the minimal geodesic:

\[
\tilde e_{t+1}=
\mathcal P_{r_t\rightarrow r_{t+1}}(e_t).
\]

The v1 profile applies:

\[
e_{t+1}=
\frac{5}{8}\tilde e_{t+1}+\eta_{t+1}.
\]

Equivalently, the restitution fraction is \(3/8\). The model contains no
syndrome function, decoder table, learned parameters, optimizer, feedback
search or adaptive coefficient.

The maximum tangent magnitude is `1,400,000 μrad`. A larger combined impulse is
clamped to that declared bound before the exponential map.

### Perturbations

The default impulse magnitude is `480,000 μrad`. Its tangent direction comes
from an xorshift32 stream initialized by FNV-1a over:

```text
seed : manual|auto : sequence : point
```

The random-looking direction is therefore explicit deterministic input. There
is no hidden entropy. Manual impulse sequence/point pairs are included in the
recording.

## 5. Octahedral sphere mapping

For normalized \(p=(x,y,z)\), first apply L1 normalization:

\[
(a,b,c)=\frac{(x,y,z)}{|x|+|y|+|z|}.
\]

If \(c<0\), fold the lower hemisphere:

\[
\begin{aligned}
a' &= (1-|b|)\operatorname{sgn}(a),\\
b' &= (1-|a|)\operatorname{sgn}(b).
\end{aligned}
\]

Otherwise \(a'=a,\ b'=b\). The square coordinate is:

\[
u=\frac{a'+1}{2},\qquad
v=\frac{b'+1}{2}.
\]

The decoder reverses the square transform, reconstructs
\(z=1-|x|-|y|\), unfolds a negative \(z\), then normalizes.

For resolution \(N\):

\[
c=\min(N-1,\lfloor uN\rfloor),\quad
r=\min(N-1,\lfloor vN\rfloor),\quad
\ell=rN+c.
\]

The LUT stores the decoded cell-centre vector for every \(\ell\).

## 6. Quantized identity

No floating-point value enters a frame identity.

| Quantity | Integer encoding |
|---|---:|
| Bloch/reference xyz | `round(value × 1,000,000)` |
| Octahedral u/v | `round(value × 65,535)` |
| Angular deviation | microradians |
| Recovery delta | signed microradians |
| Grid and forecast address | exact integer |
| Flags | exact bit field |

Safe-integer canonical JSON accepts only null, booleans, strings, safe
integers, arrays and string-keyed objects. Object keys sort recursively. There
are no identity-bearing floats.

### Imported datasets

CSV/JSON vectors are parsed locally, normalized and immediately quantized.
The recording configuration commits:

- SHA-256 of the exact imported text;
- dense sequence and point addresses;
- observed and optional reference xyz integers.

An absent reference vector defaults to the observed vector. Missing point rows
at a later sequence carry the prior sample forward. Imported frames set flag
`16`; they are not passed through the generated-scenario contraction because
that would replace rather than record the supplied observation. Forecast and
geometry operate on the imported frame path normally.

## 7. Frame chain

Frame order is:

```text
(sequence 0, point 0)
(sequence 0, point 1)
...
(sequence 1, point 0)
...
```

The first predecessor is 64 zero hexadecimal digits. For later frames:

\[
h_t=\operatorname{SHA256}(
\texttt{"BLOCH/FRAME/v1"}\parallel 0x00\parallel
\operatorname{canonicalJSON}(\text{frame core})
).
\]

The frame core contains its predecessor hash but not its own hash. This avoids
a self-hash cycle.

The outer recording uses the same pattern under
`BLOCH/RECORDING/v1`. Its core commits:

- application and engine version;
- determinism and claim boundary;
- normalized configuration;
- fixed profile;
- manual event schedule;
- frame count, last sequence and head frame hash;
- complete frame array;
- dual-window geometry bundle.

## 8. Replay

Verification performs:

1. recording receipt recomputation;
2. predecessor check for every frame;
3. frame hash recomputation;
4. frame-count and head-hash consistency checks.

Replay then:

1. initializes a new recorder from the committed configuration;
2. queues the committed manual impulses at their declared sequence and point;
3. reproduces every automatic scenario event;
4. advances through `lastSequence`;
5. recomputes the geometry bundle and recording receipt;
6. requires exact head-frame and recording hash equality.

Any changed integer, address, flag, event, predecessor or geometry result fails
closed.

## 9. Extrapolation

Given the last two observed vectors \(s_{t-1},s_t\), the forecast determines
their minimal rotation axis:

\[
a=\frac{s_{t-1}\times s_t}{\lVert s_{t-1}\times s_t\rVert},
\qquad
\omega=\operatorname{atan2}(
\lVert s_{t-1}\times s_t\rVert,
s_{t-1}\cdot s_t).
\]

For horizon \(h\), it applies Rodrigues rotation:

\[
\hat s_{t+h}=R(a,h\omega)s_t.
\]

This is fixed constant-angular-velocity extrapolation, not machine learning.
The forecast becomes a LUT address in the frame. It does not feed the
contraction dynamics.

## 10. Transition graph and companion geometry

The last \(W+1\) sequences define \(W\) per-point transitions over LUT cells.
The default windows are:

```text
short = 16
long  = 64
stride = 1
```

### 10.1 Forman

Unweighted mode uses:

\[
F(e)=4-\deg(u)-\deg(v).
\]

Weighted mode treats the pinned integer class weight as parallel-edge
multiplicity:

```text
drift 1
recovery 2
impulse 3
```

The window reports `maxAbs` and

\[
\sum_e |F(e)|w(e).
\]

The declared bounds are `64` and `32,768`.

### 10.2 Spectral moments

Let \(A\) be the symmetric transition adjacency matrix, \(D\) its degree
matrix and \(L=D-A\). The witness computes exact integers:

\[
\operatorname{tr}(L)=\sum_i d_i,
\]

\[
\operatorname{tr}(L^2)=\sum_i d_i^2+\sum_{i,j}A_{ij}^2.
\]

It also records vertex count, edge multiplicity and connected-component count.
These values are spectral fingerprints without placing a floating eigensolver
inside canonical identity.

### 10.3 Relative holonomy

When the reference path closes within `125,000 μrad`, each polygon is
triangulated on \(S^2\). For a spherical triangle \(a,b,c\):

\[
\Omega(a,b,c)=2\operatorname{atan2}
\left(
\det[a,b,c],
1+a\cdot b+b\cdot c+c\cdot a
\right).
\]

The spin-\(\frac12\) Berry phase receiver is \(-\Omega/2\). The witness stores
the wrapped difference between observed and reference phase in microradians.
`deltaP` is one only when a closed window exceeds `5,000 μrad`.

This relative phase is a trajectory diagnostic. It is not HERESY-SEC authority
holonomy and is not a physical measurement.

## 11. Sonification receiver

Recorded addresses and errors map to a separate deterministic audio layer:

| Frame field | Receiver |
|---|---|
| LUT column | Log-frequency |
| LUT row | Equal-power stereo pan |
| Error magnitude | Level and upper-partial energy |
| Impulse flag | Hash-seeded metallic transient |
| Contracting flag | Resolving subharmonic |

The writer emits stereo 16-bit little-endian PCM WAV and includes every source
sequence. Up to 512 sequences retain the nominal 75 ms spacing. Longer paths
are deterministically fitted into a 38.4-second sequence span rather than
silently truncating the beginning. The audio receipt commits the source frame
head, frame count, rendered sequence range, effective step duration, mapping,
output format, measurements and WAV SHA-256.

Sound is not evidence and is not an intrinsic property of a Bloch sphere.

## 12. Determinism class

Frame identities are quantized and canonical. Re-running the same engine with
the same configuration and event schedule in the same JavaScript numerical
environment produces bit-identical frames, geometry and audio.

The profile does not claim a cross-engine transcendental ABI for `sin`, `cos`,
`atan2` and related operations. This is therefore named
`replay-safe-quantized-identity`, not cross-runtime canonical strict.

Canvas coordinates, viewport size, device pixel ratio, pointer input, playback
volume, wall clock, file names and locale do not enter the recording identity.

## 13. Scientific boundary

The model is useful for making rō'nin's computational proposal inspectable and
for testing its path-recording and contraction semantics.

It does not establish that:

- a physical qubit follows the authored reference manifold;
- an uncontrolled quantum channel obeys the fixed contraction;
- a passive device supplies the required energy landscape;
- coherence, leakage and mixed-state dynamics are adequately represented by
  pure unit vectors;
- the construction satisfies QEC threshold or fault-tolerance conditions.

A hardware claim requires a separate physical Hamiltonian/open-system model,
noise assumptions, encoded subspace, experimental protocol and evidence.

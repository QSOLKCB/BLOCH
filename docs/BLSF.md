<!-- SPDX-License-Identifier: MPL-2.0 -->
# BLSF v1 binary state-frame format

`BLSF` is BLOCH's compact fixed-record export. All multi-byte fields use
little-endian order.

## File header — 32 bytes

| Offset | Size | Type | Field |
|---:|---:|---|---|
| 0 | 4 | ASCII | `BLSF` |
| 4 | 2 | uint16 | format version = `1` |
| 6 | 2 | uint16 | record bytes = `64` |
| 8 | 4 | uint32 | record count |
| 12 | 2 | uint16 | LUT grid resolution |
| 14 | 2 | reserved | zero |
| 16 | 4 | uint32 | xyz scale = `1,000,000` |
| 20 | 4 | uint32 | angle scale = `1,000,000` |
| 24 | 8 | reserved | zero |

## Frame record — 64 bytes

| Offset | Size | Type | Field |
|---:|---:|---|---|
| 0 | 4 | uint32 | sequence |
| 4 | 2 | uint16 | point index |
| 6 | 2 | uint16 | flags |
| 8 | 4 | uint32 | observed LUT index |
| 12 | 4 | uint32 | reference LUT index |
| 16 | 4 | uint32 | forecast LUT index |
| 20 | 12 | 3 × int32 | observed xyz at profile scale |
| 32 | 12 | 3 × int32 | reference xyz at profile scale |
| 44 | 4 | uint32 | error microradians |
| 48 | 4 | int32 | recovery microradians |
| 52 | 12 | bytes | first 96 bits of frame SHA-256 |

The binary hash prefix is an index/check aid, not a substitute for the complete
JSON receipt. Use the `.recording.json` artifact to verify full hashes,
predecessors, configuration, manual events and geometry.

## Flags

| Bit | Value | Meaning |
|---:|---:|---|
| 0 | 1 | manual impulse |
| 1 | 2 | automatic scenario impulse |
| 2 | 4 | prior deviation contracted this step |
| 3 | 8 | forecast available |
| 4 | 16 | imported trajectory sample/carry-forward frame |

Unknown bits are reserved for future versions and must not be assigned a v1
meaning.

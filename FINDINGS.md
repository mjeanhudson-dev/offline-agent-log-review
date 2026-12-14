# Technical findings and uncertainty

These observations document a prior Android file and background job review. The tools are designed for new, independently supplied data. Device identifiers, personal paths, raw files, full logs and conversation history are excluded.

## Binary sample

| Check | Observation |
| --- | --- |
| Length | 544 bytes |
| CRC32 | A9E4F1F6 |
| SHA-256 | f87776d664f9b831e08337a29e1919f6c9fe680a6854d50a6ebfbe6216881f87 |
| Prefix in hex | 7f 45 94 16 d9 8d be 28 7b c4 b7 36 db 76 6a b5 |
| Observed byte values | 233 of 256 |
| Empirical Shannon entropy | Approximately 7.653 bits per byte in this short sample |
| Longest printable ASCII run | Seven bytes |
| UTF-8 replacement characters in a lossy decode | 229 |

The ZIP listed a single .nomedia file with matching size and CRC32. Its AES-256 protection applied to the archive entry. The raw file was supplied separately. CRC32 supports a match but has collisions. No decryption of the archive or binary was established.

The first four bytes differ from ELF magic 7f 45 4c 46. No ordinary DEX, APK/ZIP or SQLite signature was found. Whole-file decoding as gzip, zlib, raw DEFLATE, bzip2 and XZ/LZMA did not succeed. The sample had no repeated three-byte sequences. Its format, purpose and writer remain unknown. None of these checks establishes safety or maliciousness.

## Smaller Android markers

One displayed WhatsApp media subdirectory path ending in “WhatsApp Bug Report Attachments” measures 93 UTF-8 bytes, consistent with an observed length. Example parent paths for the same app’s sent images and private images measure 82 and 85 bytes. Length matches alone do not identify file contents. Android MediaProvider can write an empty value or the exact parent path to a .nomedia marker. That behavior is a plausible explanation for some smaller markers. It does not explain the binary above. The displayed file sizes together amount to roughly 2 KB of content, insufficient on their own to explain large changes in free space.

## Work history

Three overlapping CSV sections contained 797, 751 and 751 records. The last two matched and the first shared 623 records with each. Deduplication by the entire parsed row left 925 distinct rows from 2,299 appearances. Two trailing lines outside the job table were excluded. Exact duplicates are separate from retries or repeated tasks with distinct timestamps.

| Task | Distinct rows | Message marked “Not compliant” |
| --- | ---: | ---: |
| DATA_OBSERVER | 294 | 0 |
| TASK_RECOVERY | 285 | 284 |
| REALTIME_DATA_COLLECTOR | 243 | 84 |
| BATCH_DATA_COLLECTOR | 26 | 25 |
| BATCH_ANALYSIS | 25 | 24 |
| REALTIME_ANALYSIS | 19 | 1 |
| Unknown | 19 | 0 |
| PDE_MAINTENANCE | 11 | 9 |
| SEARCH_INDEXING | 2 | 2 |
| RELATION_ANALYSIS | 1 | 1 |
| Total | 925 | 430 |

All 925 distinct rows showed END and NOT_STOPPED with durations matching the timestamps. The label “Not compliant” has no documented rule in the export. Of the 243 real-time collector entries, 140 said noData, 84 said Not compliant and 19 said success. Those counts measure rows. They do not count individual records or transmissions. A batch message named 37 categories. The review found metrics without underlying messages, typed text or coordinates. A repeated 99999.0 temperature on 38 jobs looked like an unavailable-value placeholder.

PDE_MAINTENANCE, a release label of 7.3.31.4 and Samsung-specific categories are consistent with Samsung Personal Data Engine. No package ID established that attribution. The latest observed job ended roughly 33 hours before the archive entry’s modification time, assuming the clock offset inferred from the ID timestamps. A screenshot showed a time about ten minutes later than the archive. A modification timestamp cannot establish creation time.

No reference to the sample name, checksum, digest or observed parent folder linked this work history to the binary. The evidence did not establish an unauthorized runtime, an external actor, data exfiltration or the cause of storage changes. These conclusions are limited to the reviewed material.

### A second check on ID formatting

An offline replay revealed an invisible U+FEFF character at the start of 21 ID values. Removing one leading U+FEFF from each affected ID for comparison alone collapses 12 more rows. This leaves 913 distinct rows and 426 “Not compliant” messages. The table above retains the exact parsed values and the earlier 925-row result. A byte order mark can be introduced when exports are combined. This difference does not establish additional job executions or deliberate modification.

## Separate protocol review

The JSON-RPC tools were tested with synthetic records. Counts from those tests are separate from the Android work-history measurements. Keep any future evidence record separate from interpretations, model outputs and test fixtures.

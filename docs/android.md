# File Review on Android and desktop

## The first 60 seconds

1. [Open File Review](https://mjeanhudson-dev.github.io/offline-agent-log-review/) in Chrome or Samsung Internet. For offline use, download the standalone index.html and open it in your browser. If you see source code, you are viewing the GitHub file listing. Use the download button and open the saved HTML instead.
2. Tap **Try a sample log**. No personal file is needed. Four of the five example entries are messages between programs. The fifth is an ordinary JSON note.
3. Tap **File 1**. Each label tells you what kind of entry was found. The numbers below it tell you where to find it in your copy of the log.
4. Tap **Clear**. This removes the results from both tabs. It does not delete any of your files.
5. Tap **Choose files** and pick copies of your own logs. You can start with just one. You do not need to upload a file, sign in, install an app or grant access to your whole phone.

## Large files on a computer

1. Use **File size limit** above **Choose files**. Choose the smallest setting that fits the largest file you want to inspect. The setting is shared by **Review logs** and **Compare files**. A higher setting allows a larger file without reserving that much memory.
2. Select a local copy. Start with one large file. Keep the tab open while File Review calculates SHA-256 and reads the records. Progress restarts for each operation. **Stop** cancels the current operation. Earlier completed files stay in your results.
3. If **Review logs** skips a large file, increase the limit and press **Retry partial or skipped files**. Completed retries replace the previous results. In **Compare files**, raise the limit and choose the file again.
4. Expand the result to see which limit was used. **Clear** removes results and keeps the current setting. Reloading the page restores 32 MiB.

| Example file | Choose |
| --- | --- |
| A small phone log | 32 MiB · Phone |
| A 100 MB log | 128 MiB |
| A 400 MB file | 512 MiB |
| A 600 MB file | 1 GiB |
| A 3 GB file | 4 GiB |
| A 6 GB file | Custom size, then enter 8192 for 8 GiB |
| A 12 GB file | Custom size, then enter 16384 for 16 GiB |

Custom size accepts a whole number from 1 through 1,048,576 MiB (1 TiB). One GiB equals 1024 MiB. This is the range of the control. The browser, file picker, available memory and time determine what your device can handle. The app reads large files in chunks. It leaves the originals unchanged.

For **Review logs**, the limit applies separately to the original and to one layer of expanded gzip data. A 50 MB gzip file that expands to 700 MB needs at least the 1 GiB preset. SHA-256 and **Compare files** always use the original bytes.

## Interpreting the counts

- **RPC** means a message in a format programs use to ask each other to do something or report an outcome. Entries that use other formats may be missed.
- **MCP** means Model Context Protocol. The reviewer recognizes requests for tools, prompts, resources, sampling, elicitation and discovery. It counts an entry named tools/call even if the request failed or the log is an example.
- **A2A** means Agent2Agent. The reviewer recognizes some task and message methods. A name match cannot establish who sent the request.
- **Parsed** means the file was readable in a supported format. It is not a security verdict. **Partial** means records were missed. **Inventory** means you get file information without a detailed interpretation of its contents. **Skipped** means the tool could not process the file. Tap the row for an explanation.
- **Duplicates** counts extra files with matching SHA-256. Log records in those copies count again. A work-history CSV also has its own row-level repeat count, calculated within that one file. A partial file may have no recognized RPC entries.

## Which button should I use?

| Goal | Steps |
| --- | --- |
| Compare two copies | Select **Compare files**. Use **Choose file A** and **Choose file B**. The first difference starts counting at byte 1. The technical offset starts at 0. An insertion can shift every following byte. |
| Check a download | Choose file A and expand **Check a known SHA-256**. Paste all 64 hexadecimal digits from a trusted source. A match means the contents agree with that fingerprint. |
| See a private file's name | Tap its entry and **Show private name**. Hide it before taking screenshots. |
| Get positions for all counted messages | In a file entry, tap **Prepare record index**, then **Save record index**. This rechecks the file and produces a local CSV with positions, categories and recognized methods only. It does not include raw arguments. For more than 100,000 entries, choose a part before preparing the index. Each part rechecks the entire file and covers up to 100,000 entries. |
| Give an AI a short summary | Open **Preview summary JSON**. Read the numbers first. Save or copy only if appropriate. This export has counts, a sample flag, the schema version and an unverified outcome marker. Even counts can be sensitive. |
| Give an AI the software | Send the public AI-HANDOFF.md link. You do not need to add your own files. |

## If a picker or download does nothing

A file viewer can display HTML while blocking scripts, folder selection or downloads. Open the page using a full browser. Try **Choose files** in place of **Folder**. Use the system file chooser's Documents view. A folder prompt may say “Upload” even when a page processes selected files locally. Only select copies you intend to inspect. Cancel if unsure.

For a hidden file, make a copy in Documents using My Files. If necessary, rename the copy to sample.bin. Keep the original unchanged. Never save binary data from a text editor.

If your browser blocks a JSON download, use **Preview summary JSON** and copy the displayed text. Keep clipboard history private. Clear the session and close the tab after use. If a file has changed or the browser loses access to it, select a fresh local copy.

## What stays on the device?

The new page includes its own code and artwork. It makes no external requests during analysis. Selecting files allows this page to read them in memory. The browser and OS may keep their own history. If you use a hosted page, the host receives an ordinary page request. For private work, keep a verified local copy, disconnect before opening it, and choose local files rather than cloud placeholders. Never send personal files to a crawler.

## Limits

Review up to 500 files in one session. The file size control is available in **index.html**. Earlier standalone tools retain their original limits.

- A whole JSON document or one JSONL line must fit in 2 MiB. For larger logs choose a JSONL export with one complete record per line. A large single JSON object may still be skipped. You can still hash it or compare its bytes.
- At 32 MiB or below, the phone settings stop JSONL parsing at 100,000 records or 200,000 lines. Whole arrays are limited to 100,000 items. Work history CSV is limited to 4 MiB or your selected limit, whichever is smaller.
- Above 32 MiB, the JSON record and line count limits are lifted. The size limit on each record still applies. For CSV over 4 MiB, the reader skips individual records larger than 1 MiB. It stops counting after 1,000,000 nonblank records including headers, 250,000 distinct data rows or 50,331,648 UTF-16 code units of stored comparison keys. Check for **Partial** before relying on the counts. Increasing the file size setting cannot override these CSV safeguards.

The work history reader expects UTF-8 and the following 15-column header.

```text
ID,State,StartTime,EndTime,StopTime,duration,workTag,Tags,runAttemptCount,stopReason,Pid/Tid,Temp(℃),totalPSS(MB),CPU(%),msg
```

If an ID starts with an invisible U+FEFF character, the tool shows two counts. The first retains the character and the second ignores one at the beginning of the ID. These are comparisons per file. Neither count proves how many jobs ran.

Renamed files are checked for recognizable data. ZIP and SQLite are identified by common signatures. This page never queries a database or executes a selected script. It does not provide a complete audit of your device, determine intent or decrypt unknown files.

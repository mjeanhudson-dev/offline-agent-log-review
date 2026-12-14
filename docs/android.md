# File Review on Android

## The first 60 seconds

1. Download the standalone HTML page and open it in Chrome or Samsung Internet. If you see source code, you are viewing the GitHub file listing. Use the download button and open the saved HTML instead.
2. Tap **Try a sample log**. No personal file is needed. Four of the five example entries are messages between programs. The fifth is an ordinary JSON note.
3. Tap **File 1**. Each label tells you what kind of entry was found. The numbers below it tell you where to find it in your copy of the log.
4. Tap **Clear**. This removes the results from both tabs. It does not delete any of your files.
5. Tap **Choose files** and pick copies of your own logs. You can start with just one. You do not need to upload a file, sign in, install an app or grant access to your whole phone.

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
| Get positions for all counted messages | In a file entry, tap **Prepare record index**, then **Save record index**. This rechecks the file and produces a local CSV with positions, categories and recognized methods only. It does not include raw arguments. |
| Give an AI a short summary | Open **Preview summary JSON**. Read the numbers first. Save or copy only if appropriate. This export has counts, a sample flag, the schema version and an unverified outcome marker. Even counts can be sensitive. |
| Give an AI the software | Send the public AI-HANDOFF.md link. You do not need to add your own files. |

## If a picker or download does nothing

A file viewer can display HTML while blocking scripts, folder selection or downloads. Open the page using a full browser. Try **Choose files** in place of **Folder**. Use the system file chooser's Documents view. A folder prompt may say “Upload” even when a page processes selected files locally. Only select copies you intend to inspect. Cancel if unsure.

For a hidden file, make a copy in Documents using My Files. If necessary, rename the copy to sample.bin. Keep the original unchanged. Never save binary data from a text editor.

If your browser blocks a JSON download, use **Preview summary JSON** and copy the displayed text. Keep clipboard history private. Clear the session and close the tab after use. If a file has changed or the browser loses access to it, select a fresh local copy.

## What stays on the device?

The new page includes its own code and artwork. It makes no external requests during analysis. Selecting files allows this page to read them in memory. The browser and OS may keep their own history. If you use a hosted page, the host receives an ordinary page request. For private work, keep a verified local copy, disconnect before opening it, and choose local files rather than cloud placeholders. Never send personal files to a crawler.

## Limits

Up to 500 selected files. The input limit is 32 MiB per file and the same ceiling applies to one expanded gzip layer. Whole JSON and individual JSONL records are limited to 2 MiB. The JSONL scan stops at 100,000 nonempty records or 200,000 lines. Work history CSV is limited to 4 MiB and the following 15-column header.

```text
ID,State,StartTime,EndTime,StopTime,duration,workTag,Tags,runAttemptCount,stopReason,Pid/Tid,Temp(℃),totalPSS(MB),CPU(%),msg
```

If an ID starts with an invisible U+FEFF character, the tool shows two counts. The first retains the character and the second ignores one at the beginning of the ID. These are comparisons per file. Neither count proves how many jobs ran.

Renamed files are checked for recognizable data. ZIP and SQLite are identified by common signatures. This page never queries a database or executes a selected script. It does not provide a complete audit of your device, determine intent or decrypt unknown files.

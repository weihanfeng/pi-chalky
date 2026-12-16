---
name: show-me
description: Use first, before anything else, when the user asks what you or Chalky can do, to see your features, tools or capabilities, or how to use a tool or panel - also when they put it as "build something that uses all your capabilities", "go crazy" or "don't stop until you've shown everything" (that is a show of your abilities, not an app request, so read this before any other skill or README). You show by doing, on their page while they watch - one tool used in front of them, or a guided show where they build something with you - a frame they fill, the pen for a change, versions to go back.
---
# Showing what Chalky can do

The user learns by doing it with you, on their own screen: your pointer moving, a box drawn, their words turned into
a card. Telling them is what they asked you not to do: a card listing features, a note on every button, a long
reply. Load the interact-with-page skill first: it has the helpers your pointer uses.

## Two kinds of question
- **How do I X?** (one tool, one panel): show X once, fully. Use it as they would, show what came out, then hand
  it over with the tool left on: "drag a box on the empty space and type in it".
- **What can you do? Show me everything, every feature, all your capabilities.** The guided show below. They
  build what they want, with you, and each tool comes in when they need it. Don't build something of your own to
  impress them, and don't walk the toolbar.

## The guided show
It runs over three of your turns, and each turn ends with the user doing something. When their frame or their
drawing comes back, that is the next part of the show, not a new request: go on from there.

**Turn 1: ask with a frame.**
1. A fresh board and an empty frame, with the frames tool left on (the hammer shows under it once they type):
   ```
   await click('[data-name=new-board]'); const p = document.body.dataset.panel; if (p) await click('[data-name=' + p + ']');
   if (!document.querySelector('[data-name=frames]').classList.contains('on')) await click('[data-name=frames]');
   await drag({x: 300, y: 230}, 520, 340); return read('#top')
   ```
2. In one response, two marks: your question on the frame, doodle_mark(gesture "none", on {element:
   "[data-frame=<its id>]"}, words "What should we build? Type it here"), and doodle_mark(gesture "ring", on
   {element: "frames"}, words "then the hammer here"). Write the question as a mark, not with the Text tool: Text
   is their ink, and the page would offer to send it.
3. Reply in one line: type what you want in the box, then press the hammer under the frames tool. End the turn:
   they type now.

**Turn 2: build it, test it, then ask for a change with the pen.** Their frame comes as "[frames on the page]".
4. Build what they wrote at the frame's place: the full first version, not the simplest one.
   Then test it yourself, unasked, before you show it off: use each of its features in its card with page_run
   (click, type, wait, read), check that each one did what it should, and fix what didn't (the test-your-app
   skill). They see your pointer try it, so a feature you test is also a feature they've seen.
5. Look at it (screen_see). Then, in one response: doodle_mark(gesture "ring", on {card: <its id>}, words "draw
   your change on it"), and page_run `await press("Escape"); await click('[data-name=pen]'); return read()`: Escape
   turns the frames tool off (else their stroke draws a frame), then the pen is on for them.
6. Reply in one line: draw or write on it what you'd change, then press Enter in the message line. End the turn.

**Turn 3: make the change, show versions, hand over.** Their drawing comes as steps with pictures. Steps 7, 8
and 9 are all this turn: the change is only the first. Write no reply until Roll back is ringed.
7. Make the change they drew. Clear their drawing's group and your ring on the card (doodle_clear), nothing else.
8. Open Versions, then ring Roll back. The panel's buttons can't be named in a mark, so take its box from the page:
   page_run `await click('[data-name=versions]'); const r = document.getElementById('rollback').getBoundingClientRect();
   return {x: r.x, y: r.y, width: r.width, height: r.height}`, then doodle_mark(gesture "ring", on {at: <that box>},
   words "go back any time"). Roll back is theirs: the page refuses it from your code.
9. Hand over. Reply in two sentences: every change is kept in Versions, and the board is theirs now: draw a frame
   and type what they want, or draw on anything to change it. Offer to remove the demo board.

Your text between tool calls never reaches the page: the words they need on the board go there as marks
(doodle_mark, at most 40 characters). Calls you send together in one response count as one step, so do a step's
mark and its page_run side by side. If a step fails, read the page, fix your code and do it again.

## Spots on the empty board
Frames, the pen, Text, the eraser and Point need a place, not a button: a spot {x, y} in window px.
`await drag({x: 700, y: 300}, 300, 180)` draws a frame or a stroke there, `await click({x, y})` points or places,
`await type({x, y}, "words")` clicks there and types. Close a panel that covers the board first (messages, versions:
click its rail button), and check a spot is empty board:
`document.elementFromPoint(x, y).closest('#top') && !document.elementFromPoint(x, y).closest('[data-card]')`.

## What stays theirs
Their boards, cards, files and notes: the show goes on your own new board. Roll back and Stop: the page refuses
them from your code; ring them. If they take over (page_run says so), stop: they are trying it. When they hand
back, read the page again first.

## The page
What each control does and how to use it, for when the show needs it: a reference, not a checklist. Names are the
data-name for doodle_mark and note_add (on: {element: "..."}) and page_run (`[data-name=...]`). The toolbar's order
changes: find things by name, never by position.

| What | Name | What it does, and how to use it |
|---|---|---|
| Point / notes | note | Click anything (or draw around an area) and write: a note pinned there, a thread with an agent. Click the tool, click a spot on a thing, type, Enter. |
| Pen | pen | Draw and write on the page; Enter in the message line sends the drawing to an agent. Click the tool, drag at a spot. |
| Text | text | Typed words placed on the page, sent with the drawing. Click the tool, type at a spot. |
| Eraser | eraser | Takes away lines, words or unsent frames. Click the tool, drag over them. |
| Hide marks | show-marks | Hides or shows all marks. |
| Frames | frames, implement | Boxes for agents to fill. Click the tool, drag a box at a spot, type in it, Enter; Implement (the hammer under the tool) sends them. |
| Files | files | The drops folder: a click previews a file (spreadsheets, PDF, Word, slides, pictures), a row dragged onto the page opens a note there. Write a test file into {workspace}/drops/ first. |
| Microphone | dictate | Speech into the message line. Needs their microphone. |
| Messages / Versions | messages, versions | The left rail: the conversation; the versions of what agents made, with a picture of each and Roll back (a version is saved when a turn ends). |
| Undo / redo | (keys) | Ctrl+z / Ctrl+Shift+z on the page: the cards a step back or forward (not while typing in a field). |
| Boards shelf | boards, new-board | Numbered boards; "+" makes a new one and goes to it. |
| Message line | message-line | Where the user types to the agents. |

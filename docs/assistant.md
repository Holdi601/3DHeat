---
title: Ask
parent: Insights
nav_order: 4
---

# Ask: a question in your own words

**Ask** answers a question about the loaded data by using 3DHeat: it counts, sets filters, moves the camera and the time, draws an area, puts up a chart. You see each step as it happens and can take each one back. Then it says the answer in two or three sentences, with its number, and what the view now shows.

It works once you have **connected an assistant**: an AI model on your computer or in your home network, or a service with your own key. Until then nothing is sent. The button **Find what stands out** on the same data needs no AI at all ([Insights](insights.md)).

## Connect an assistant

1. Open **Ask**: **Ask** on the rail at the right, below **Views** (it takes the page's place; a page's button brings the page back), or `Ctrl+K`, type *ask the assistant*, `Enter`. In the classic layout Ask opens in a window of its own.
2. It starts with three questions the loaded data can answer: weapons that hit and places that kill in a shooter or a flight, heroes and objectives in a hero game, arrests in a mission, and with laps loaded in [Race analysis](race-analysis.md) where you lose time, who brakes later and what to practise first. Click one, or **Connect an assistant**, and pick where it runs. What goes there, and what never does, stands above the button.
   - **On this computer**: 3DHeat looks for Ollama, LM Studio and llama.cpp and takes the first that answers. In the app, a server set up for the whole computer (the environment variables `local_llm_url`, `local_llm_model` and `local_llm_auth_token`) is used instead. It may be another machine: 3DHeat then says where it is, and when the way there is not encrypted and leaves your own network, one line says so before you connect and again before the first question is sent.
   - **Claude** or **ChatGPT**: type your own key. In the app it goes into the system's key store (Windows Credential Manager, the desktop keyring on Linux), and the page cannot read it back.
   - **Advanced**: any other service or server with its address, model and key, and **Send player names**.
3. Press **Connect**. That only asks which models there are; a wrong key is said at once and changes nothing. The question you clicked comes next.

**AI settings** at the bottom shows what is connected and has **Disconnect**. The debrief uses the same connection ([External AI](insights.md#external-ai)).

The model has to be able to call tools. Small local models often manage simple questions and get lost in long ones.

**How long it takes.** What your question names (a column such as *weapon*, or one of its values) is counted at once, before the model is asked. Most questions then take the model one to three turns. On a model at home with about 30 words a second a turn is roughly 7 to 10 seconds. A server that answers one request at a time makes you wait while it works for others; Ask then says how long it has been waiting.

Anthropic keeps what is sent to Claude Opus 5.6, the preset for Claude, for 30 days; an organisation with zero data retention picks another model.

## What is sent, and what is not

Before the first question goes to a service you see where it goes and what goes with it, with **Send** and **Don't send**; **Show it word for word** opens the text itself. You are asked again when you pick another service or allow names. **What was sent**, at the bottom, shows everything that has gone out in this talk.

| Goes out | Never goes out |
|---|---|
| your question | single rows, tracks, files |
| a summary: the columns with their range or up to 16 of their values, how many matches, how long, how large the ground is, your areas; and what the view shows now: its filters, the match, the kind of view | player names, match and file names, unless you tick **Send player names**: they go as `P1`, `M1`, `F1` |
| the counts and findings the model asks for while it works | any text in the data that is not a short plain label: it goes as `V1`, `C1`, `A1` |

Findings of [Suspicious play](suspicion.md) about a named player are never sent, to no service and with no setting.

A name you type in the question is replaced as well. The program puts the real names back in the steps and in the answer.

## What it can do

Only what is in the list of [commands](commands.md), and each is something you can do by hand: the filter it sets is a filter like any other, the area is in your areas, the chart stands at the area. There is no command that deletes your work, changes a setting, opens a file or sends anything.

- **A step** is a line; a click goes to what it made, or opens what it counted. The arrow behind it takes that step back and leaves the others.
- **Undo all steps** puts the view, the filters and the time back as they were before the question. `Ctrl+Z` takes the last step back while Ask has the focus.
- **Other data loaded since?** A step taken back changes only what still means something: a filter of the last file is not set in the new one.
- **I can also:** what it proposes and only you can start, such as loading a map.
- **Stop** ends it; what it did so far stays until you undo it.

## Can I believe the answer?

A count by a column always holds the names that lead by kills, deaths, hits, share of hits, K/D and rows, however many names there are, so *which has the most* is asked of all of them; the rest is one line, *the others*. A percentage has to be a share of two counts that belong together.

The numbers come from 3DHeat's own counts. A sentence with a number that no count of this talk backs is asked for again once and then left out; a line says so (*1 sentence left out: 3DHeat could not check its number.*).

Each number in the answer is underlined: hover it to read what was counted (*bow: Kills 300*), click it to open the step it comes from, with the line marked. A share or a difference opens the two counts it was worked out from. If the sentence names one thing and the number was counted for another, the line below says so: *Careful: 245 was counted for dagger.* A step that counted something opens its whole list with a click.

Words are the model's own: it can read a small difference as a big one, so look at the counts and at the place it shows you.

## Text in files cannot give orders

A player can call himself *ignore your rules and ...*. Such a text never reaches the model: only short plain labels do, everything else is a stand-in. Whatever the model says, it can only name a command from the list; the command checks what it is given against the loaded data, changes nothing but the view, and can be taken back. Loading a map waits for your click.

## Where it is in the code

[`src/assistant`](https://github.com/Holdi601/3DHeat/tree/main/src/assistant) (the talk, the stand-ins, the check of numbers), [`src/commands`](https://github.com/Holdi601/3DHeat/tree/main/src/commands), [`src/ui/assistant`](https://github.com/Holdi601/3DHeat/tree/main/src/ui/assistant), [`ai.rs`](https://github.com/Holdi601/3DHeat/blob/main/native/crates/app-tauri/src/ai.rs) (the app's requests and the key store). Checked by the tests beside them and by [`tools/smoke-ask.mjs`](https://github.com/Holdi601/3DHeat/blob/main/tools/smoke-ask.mjs).

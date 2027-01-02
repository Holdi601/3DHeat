---
title: Team debrief
parent: Insights
nav_order: 5
---

# Team debrief

For shooters played as a team (Ready or Not, Counter-Strike 2, Rainbow Six Siege, or any data with people, view directions and shots), the team debrief shows how you worked together: who went into which room first, which corners and doors nobody looked at, how quickly the first shot came, and which deaths were answered. Every line is one sentence. Click it to see the moment.

## Try it

1. Load a match or mission, and its map. Without the map it can only tell answered deaths and hits on people who had surrendered.
2. On the **Match** tab open **Analyse**, then **Team debrief**, and press **Look at this match**. You can keep watching while it measures.
3. Click a line. The time goes to two seconds before the moment and the camera looks down on it, with the roof cut off. **Through the eyes of ...** shows what that person had in view.
4. Tick **Paint on the floor who looks where** and let the match run: every person's view lies on the floor in their own colour and ends at the walls.
5. In a match with rounds the list at the top shows **All rounds** or one of them. With a [filter on the round](filters.md), say on rounds 3 and 7, it shows those.
6. The arrows beside the clock can go through the same moments: pick **Team moments** there.

## Room by room

The list **Room by room** follows the team through the building: who went into each room first, who came how many seconds later, and after how long the room had been looked over. Click a room to go there. Rooms, doors and passages have numbers, and the picture shows the same ones.

## Who looks where

With the paint on, the floor of the 3D view shows at every moment:

| On the floor | Meaning |
|---|---|
| A fan in a person's colour | What this person looks at now, up to 20 m. It ends at walls and shut doors |
| Amber floor | Part of a room the team went into that nobody has looked at up to this moment. It goes away as soon as somebody looks |
| An amber bar across a doorway | A way in from somewhere the team has not been, and nobody is watching it right now |
| A white bar | The same, but somebody is watching it |

In a match between two teams, pick below the check box whose view you want to see.

## What it shows

| Line | What was measured |
|---|---|
| Into the room | The first time a team goes through a doorway into a room it has not been in: the order, the seconds between them, and who turned left, right or went straight on. The numbers over the picture are the order |
| Nobody looked ... | Part of the room that nobody on the team looked at in the first 2 seconds. Drawn as a yellow fan from the doorway. If an opponent stood there, it says who |
| Every part in view | The whole room was looked at within 2 seconds |
| The only one inside, nobody followed | The second person came more than 2.5 seconds later, or not within 8 seconds. Not said when the round ended sooner |
| Both went the same way | The first two turned to the same side and the other side stayed open |
| Stood in the doorway | More than 1.5 seconds in the frame with a team mate waiting behind |
| Fired at ... | The time from the first moment the target could be seen to the first shot |
| Two different sides | Two team mates had the same opponent in view from directions at least 35 degrees apart |
| Weapon up, fired past | A team mate within 15 m stood in the line of a raised weapon, or of a shot. The game's own squad mates are left out as holders |
| Nobody watched a door | Somebody was in a room for 4 seconds or more, and nobody on the team looked at a way in from a place they had not been to. It says when an opponent came through or stood close behind. Between two teams it is only told when there was an opponent |
| Never looked at | A piece of a room's floor of 1.5 m² or more that nobody looked at while the team was in the building |
| Kept watch | Somebody stood still and looked at the same doorway for 5 seconds or more; whether an opponent came, and whether the person had just looked away |
| On their own | In another room and more than 10 m from every team mate, for 10 seconds or more. Squad mates played by the game are left out |
| Handcuffs, nobody looked | The time from giving up to the handcuffs, and stretches of 3 seconds or more in between when nobody had the person in view |
| Weapon lowered | Somebody was hit while their weapon was lowered or put away and they had not fired for 5 seconds. It is only told, not judged |
| Surrendered, handcuffs, civilian | A shot or hit on somebody who had given up, was cuffed, or is a civilian (where the recording says so). A death only counts when the shooter fired within the second before it, which is the debrief's own rule: the game also lays a later death from older wounds at the shooter |
| Answered, nobody answered | A death followed by the killer's death within 5 seconds, or not. Not said when the round ended sooner |

In a match between two teams, being alone in a doorway is normal, so those lines stand under **What else happened** and not under **Worth a look**.

**Numbers per person** holds the rooms entered, the usual distance to the nearest team mate, and the usual time to the first shot.

## In a session

In a [session](multiplayer.md), one person's **debrief** is everybody's: each viewer measures the shared match itself, and a click on a finding or a room shows the same moment and the same marks to all. Somebody who has no map loaded, or another one, sees no marks where it finds something else.

## How sure it is

- Lines are drawn through the loaded map from people's eyes. A place counts as looked at when it lies within 30 degrees of the view, with nothing solid between, for at least 0.2 seconds. Somebody can be seen inside a 90 degree view.
- It cannot know what a player noticed, heard or was told. Smoke, darkness, plants and walls broken during the match are not counted.
- Doors come from the map where it names them. Elsewhere they are worked out from the shape of the walls: a narrow place under a lintel or between two walls. That is less certain. Such a doorway is called an **opening**.
- Rooms are the floor between doors and openings. You might divide a large hall or a stairwell in another way. Yards and streets are not rooms.
- A room counts as looked over once nine tenths of its floor were in somebody's view.
- A door that stands ajar hides what is behind it, where the recording says how far it was open. Eyes are higher standing than crouching or lying, where the recording says so. Leaning round a corner is not counted.
- Where a recording does not say when a door was opened, the door counts as open from when the first person walked through. If that would change a time to the first shot, no time is given.
- Somebody who died counts as gone until the recording says they are back: a return, or health again. Where it says neither, they are gone until the round ends.
- **How this is measured**, at the end of the panel, says what this recording had and lacked.

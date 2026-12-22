# Alignment

After the search, labels with leaders move once more to agree with their neighbours: similar
directions, similar lengths, and labels that begin or end on one line.

## Context
The search prices each label on its own. Where many labels need leaders, those side by side
then point in unrelated directions at unrelated distances, and the picture looks chaotic
although every label is well placed. A person would move such labels out a little, set them
on a line and let the leaders turn gradually from one to the next.

## Decision
- **Compared with neighbours** (spec §6.10): the cost of a place includes what its leader
  lacks in common with the leaders of the three nearest anchors. Nothing is asked of the
  picture as a whole.
- **A pass of its own at the end**, one label at a time. The search stays as fast as it was,
  and hard rules, the set of labels and the priorities stay as it left them.
- **Lines come from neighbours**: a label is also tried where its edge meets the line of a
  neighbour's label, so columns form by themselves where there is room.
- **No option**: `weights.leader_length` and `weights.stability` already trade against it.

## Consequences
On the benchmark leaders turn less from one to the next, their lengths differ by about a
quarter less, and labels share a line with a neighbour more than twice as often. Pictures with
hundreds of leaders take up to a third longer to solve.

## Alternatives
- **Preferred directions** (multiples of 45°): looks technical, and neighbours agree no more
  than before.
- **Moving groups of labels** into columns together: hardly more order than single moves, for
  much more code and time.
- **The cost inside the search**: every move would change the costs of its neighbours, which
  the search relies on being fixed.

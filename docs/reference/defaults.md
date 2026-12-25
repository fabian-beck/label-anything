# Defaults

Every option of a [problem](problem.md) with its default and the values it accepts. A length
is in px, or a string with a unit such as `"0.2em"` ([lengths](problem.md#lengths)).

A [preset](presets.md) changes some of these defaults, also the preset `auto`, which applies
unless you choose another.

## Canvas and coordinates

[Problem format](problem.md#coordinates)

--8<-- "spec/defaults.md:canvas"

## Labels

[Label defaults and fonts](problem.md#label-defaults-and-fonts)

--8<-- "spec/defaults.md:labels"

## Placement

[Candidates and the solver](placement.md), [leaders](../tutorials/leaders.md),
[shapes, areas and lines](../tutorials/shapes.md)

--8<-- "spec/defaults.md:placement"

## Aggressiveness

The defaults that [`placement.aggressiveness`](placement.md#aggressiveness) changes:

--8<-- "spec/defaults.md:aggressiveness"

## Leaders

[Leaders](../tutorials/leaders.md)

--8<-- "spec/defaults.md:leaders"

## Avoidance

[Avoidance and regions](avoidance.md)

--8<-- "spec/defaults.md:avoid"

## Priority

[Priority and omission](../tutorials/priority.md). `priority.term.*` are the defaults of every
term in `priority.terms`.

--8<-- "spec/defaults.md:priority"

## Solver and degradation

[The solver](placement.md#the-solver), [the degradation ladder](placement.md#the-degradation-ladder)

--8<-- "spec/defaults.md:solver"

## Weights

The [cost](placement.md#costs) of a label is the sum of these terms and of the soft classes
it covers.

--8<-- "spec/defaults.md:weights"

## Obstacles

The defaults of every vector layer, SVG and raster image in [`obstacles`](problem.md#obstacles):

--8<-- "spec/defaults.md:obstacles"

## Output

[Output](problem.md#output)

--8<-- "spec/defaults.md:output"

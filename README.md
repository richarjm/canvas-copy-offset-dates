# Canvas Copy & Offset Assignment Dates

A Tampermonkey userscript for Canvas LMS that makes it easier to
copy assignment dates from one assignment to another.

## Features

- Copy the default "Everyone" due date
- Copy differentiated assignment dates by section or student
- Offset dates by weeks or days
- Optionally copy and offset Available From / Until dates
- Works with regular Canvas assignments
- Works with New Quizzes
- Detects New Quiz destinations automatically
- Optionally schedule New Quiz results to become visible after a
  selected number of hours or days
- Uses the destination's latest due date when calculating the
  result-release date
- Handles Canvas course time zones

## Installation

1. Install the Tampermonkey browser extension.
2. Open the ".user.js" file using the Raw button.
3. Tampermonkey will offer to install the script.
4. Open a Canvas assignment or New Quiz.

## Important

This script modifies assignment dates through the Canvas API.

The "Copy & Offset Dates" operation overwrites the destination's
existing differentiated assignment dates.

Use with an account that has permission to modify the relevant
assignments.

## Compatibility

This script was developed and tested with Canvas LMS.

Canvas installations may use different domains or features, so
behavior may vary between institutions.

## Version

4.4.0

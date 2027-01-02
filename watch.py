#!/usr/bin/env python3
"""python3 watch.py status.json   Prints "go" when the home machine has missed a round, otherwise why not.

Reads only the times in status.json. Knows nothing about the program it wakes."""
import json
import sys
import time

QUIET, EVERY = 35 * 60, 25 * 60  # home goes every 15 minutes, so two missed rounds; the same numbers as in the program


def look(status, now):
    if now % 1800 < 7 * 60:  # its round is at 7 and 37 minutes past
        return "not a time for a round"
    home, last = (status.get(k) if isinstance(status.get(k), (int, float)) else 0 for k in ("home", "at"))
    if 0 <= now - home < QUIET:
        return "the home machine is working"
    return "done a moment ago" if 0 <= now - last < EVERY else "go"


if __name__ == "__main__":
    try:
        with open(sys.argv[1]) as f:
            print(look(json.load(f), time.time()))
    except (OSError, ValueError, AttributeError):
        print("no list yet")  # before the first round there is nothing to take over

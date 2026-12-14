"""Seed public/ from the prebuilt project ZIP before a first source rebuild."""
from pathlib import Path
from shutil import copytree

root = Path(__file__).resolve().parents[2]
for name in ('cars', 'tracks', 'world'):
    destination = root/'public'/name
    if destination.exists():
        print("Keeping", destination)
    else:
        copytree(root/'dist'/name, destination)
        print("Restored", destination)

#!/usr/bin/env python3
"""Regenerates anki-26.11-modern.apkg / anki-26.11-legacy.apkg.

Both packages are real exports of the same collection, made with the
Anki 26.11 Python backend (anki==26.11): one modern (collection.anki21b,
schema 18, COLLATE unicase name columns) and one legacy (schema 11).
The collection holds decks/notes/tags exercising exact casing
(Strasse/eszett, Istanbul dotted capital I, Greek final sigma), a note
field containing the literal text "COLLATE unicase", a custom preset
with FSRS-6 weights, and a custom preset without. Run with a Python
that has anki 26.11 installed; outputs land in /tmp/anki259/.
"""
import os, sys
from anki.collection import Collection, ExportAnkiPackageOptions, DeckIdLimit
from anki.import_export_pb2 import ExportLimit
from anki.generic_pb2 import Empty

import os
os.makedirs("/tmp/anki259", exist_ok=True)
path="/tmp/anki259/collection.anki2"
if os.path.exists(path): os.remove(path)
col=Collection(path)
# custom preset with FSRS weights + one without
conf=col.decks.add_config_returning_id("Custom With FSRS")
c=col.decks.get_config(conf)
c["new"]["perDay"]=7; c["rev"]["perDay"]=77
c["fsrsParams6"]=[0.4+i*0.01 for i in range(21)]
c["desiredRetention"]=0.85
col.decks.update_config(c)
conf2=col.decks.add_config_returning_id("Custom No FSRS")
c2=col.decks.get_config(conf2); c2["new"]["perDay"]=3; c2["rev"]["perDay"]=33
col.decks.update_config(c2)

def deck(name, conf_id):
    did=col.decks.id(name)
    d=col.decks.get(did); d["conf"]=conf_id; col.decks.save(d)
    return did
d1=deck("Straße Deck", conf)
d2=deck("İSTANBUL", conf2)
d3=deck("Σίσυφος ς", conf2)
nt=col.models.by_name("Basic")
notes=[("Straße front","back ß",d1),("STRASSE front","literal COLLATE unicase text",d1),
("İstanbul front","IĞDIR",d2),("Σίσυφος","τέλος ς Σ",d3),
("COLLATE unicase","note field byte identical COLLATE unicase",d2)]
for f,b,did in notes:
    n=col.new_note(nt); n["Front"]=f; n["Back"]=b; n.tags=["Straße","İstanbul","Σίσυφος"]
    col.add_note(n, did)
col.save()
for legacy,out in [(False,"/tmp/anki259/modern.apkg"),(True,"/tmp/anki259/legacy.apkg")]:
    col.export_anki_package(out_path=out, options=ExportAnkiPackageOptions(with_scheduling=True, with_deck_configs=True, with_media=False, legacy=legacy), limit=ExportLimit(whole_collection=Empty()))
    print(out, os.path.getsize(out))
col.close()

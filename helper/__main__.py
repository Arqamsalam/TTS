import os

from helper.main import main

main()
os._exit(0)  # a voice still at work in the background must not keep Aloud open

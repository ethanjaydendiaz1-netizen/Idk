from .cli import main

if __name__ == "__main__":      # required: macOS/Windows multiprocessing "spawn" re-imports this module in every worker
    main()

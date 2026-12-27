"""Command validation shared with the dependency-free preview and offline importer."""


class Refused(ValueError):
    def __init__(self, message, status=400):
        self.status = status
        super().__init__(message)


def require(condition, message, status=400):
    if not condition:
        raise Refused(message, status)

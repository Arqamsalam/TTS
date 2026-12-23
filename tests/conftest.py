import os
import tempfile

import pytest

os.environ["ALOUD_DATA"] = tempfile.mkdtemp()


@pytest.fixture
def anyio_backend():
    return "asyncio"

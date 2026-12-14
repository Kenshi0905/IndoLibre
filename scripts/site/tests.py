import subprocess
import sys

for path, pattern in (("tests", "test_*.py"), ("scripts/circuits", "test*.py"), ("scripts/cars", "test_indolibre*.py")):
    subprocess.run([sys.executable, "-m", "unittest", "discover", "-s", path, "-p", pattern, "-v"], check=True)

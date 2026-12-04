PY ?= python3

.PHONY: install demo mia texas test data publish clean

install:
	$(PY) -m pip install -r requirements.txt

demo:            ## run every rollout and write reports to out/
	$(PY) -m dfa_migration run rollouts/*.yaml

mia:
	$(PY) -m dfa_migration run rollouts/mia-airport.yaml

texas:
	$(PY) -m dfa_migration run rollouts/texas-border.yaml

test:
	$(PY) -m pytest -q

data:            ## regenerate the fictional sample exports (deterministic)
	$(PY) scripts/generate_sample_data.py

publish:         ## regenerate the reports served at /dfa
	$(PY) scripts/publish_reports.py

clean:
	rm -rf out

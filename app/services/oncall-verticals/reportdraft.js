const crypto = require('crypto');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');

const ROUTE = '/api/oncall/reportdraft/drafts';

/**
 * Studies on the Harrison.Rad 2 research worklist. `bodyPart` is the DICOM
 * BodyPartExamined (0018,0015) tag as the modality sent it; each finding is
 * linked to an image (slice index, and a box in percent of the image).
 */
const STUDIES = {
  'RAD2-CTB-0412': {
    modality: 'CT',
    bodyPart: 'HEAD',
    description: 'CT Brain non-contrast',
    site: 'Westmead Emergency',
    slices: 121,
    findings: {
      extraAxial: [{ text: 'Extensive subarachnoid hemorrhage involving the prepontine, interpeduncular and ambient cisterns, both Sylvian fissures, and the cortical sulci over both cerebral convexities.', slice: 44, box: [34, 38, 32, 26] }],
      ventricles: [{ text: 'Extensive intraventricular hemorrhage within the third ventricle, fourth ventricle and both lateral ventricles.', slice: 64, box: [38, 34, 24, 30] }, { text: 'Mild dilatation of the temporal horns, in keeping with early hydrocephalus.', slice: 48, box: [28, 44, 44, 16] }],
      parenchyma: [{ text: 'No established territorial infarct. Grey-white matter differentiation is preserved.', slice: 76, box: [22, 20, 56, 60] }],
      skull: [{ text: 'No calvarial fracture. Visualised paranasal sinuses and mastoid air cells are clear.', slice: 28, box: [30, 6, 40, 30] }],
    },
    impression: ['Extensive acute subarachnoid and intraventricular hemorrhage; CT angiography is recommended to assess for an aneurysm.', 'Early hydrocephalus.'],
  },
  'RAD2-CXR-0388': {
    modality: 'DX',
    bodyPart: 'CHEST',
    description: 'Chest X-ray PA',
    site: 'Royal North Shore Outpatients',
    slices: 1,
    findings: {
      lines: [{ text: 'No lines, tubes or devices.', slice: 0, box: [20, 10, 60, 70] }],
      lungs: [{ text: 'The lungs are clear. No focal consolidation, pleural effusion or pneumothorax.', slice: 0, box: [12, 18, 76, 52] }],
      heart: [{ text: 'Heart size is within normal limits. Mediastinal contours are normal.', slice: 0, box: [36, 34, 32, 34] }],
      bones: [{ text: 'No acute osseous abnormality.', slice: 0, box: [8, 8, 84, 80] }],
    },
    impression: ['No acute cardiopulmonary abnormality.'],
  },
};

/**
 * Report section templates per body part, from the report-templates@2026.12.03
 * template sync. Section order follows the radiologist structured report.
 */
const REPORT_TEMPLATES = {
  CHEST: { title: 'Chest radiograph', sections: [['lines', 'Lines and tubes'], ['lungs', 'Lungs and pleura'], ['heart', 'Heart and mediastinum'], ['bones', 'Bones and soft tissues']] },
  BRAIN: { title: 'CT Brain', sections: [['extraAxial', 'Extra-axial spaces'], ['ventricles', 'Ventricles and CSF spaces'], ['parenchyma', 'Brain parenchyma'], ['skull', 'Skull and sinuses']] },
};

function requestError(message, field) {
  const err = new Error(message);
  err.code = 'INVALID_REQUEST';
  err.status = 400;
  err.field = field;
  return err;
}

function normalizeRequest(body) {
  const studyId = String(body.studyId == null ? '' : body.studyId).trim().toUpperCase().slice(0, 40);
  if (!studyId) throw requestError('Select a study to draft.', 'studyId');
  if (!Object.hasOwn(STUDIES, studyId)) throw requestError('That study is not on your worklist.', 'studyId');
  const indication = String(body.indication == null ? '' : body.indication).replace(/\s+/g, ' ').trim().slice(0, 200);
  return { studyId, indication };
}

function draftReport(study) {
  const template = REPORT_TEMPLATES[study.bodyPart];
  let n = 0;
  const sections = template.sections.map(([key, title]) => ({
    title,
    findings: (study.findings[key] || []).map((f) => ({ id: `F${(n += 1)}`, text: f.text, image: { slice: f.slice, box: f.box } })),
  }));
  return { title: template.title, sections, impression: study.impression };
}

async function createDraft(body = {}) {
  const started = Date.now();
  const request = normalizeRequest(body);
  const study = STUDIES[request.studyId];
  const tags = [`route:${ROUTE}`, `modality:${study.modality}`, `body_part:${study.bodyPart}`];
  try {
    const report = draftReport(study);
    incrementMetric('reportdraft.draft.success', tags);
    logger.info('Report drafted', { route: ROUTE, studyId: request.studyId, modality: study.modality });
    return {
      success: true,
      draftId: `HR2-${crypto.randomInt(100000, 1000000)}`,
      studyId: request.studyId,
      model: 'Harrison.Rad 2',
      modality: study.modality,
      description: study.description,
      indication: request.indication || null,
      linkedFindings: report.sections.reduce((sum, s) => sum + s.findings.length, 0),
      ...report,
    };
  } catch (error) {
    incrementMetric('reportdraft.draft.error', tags);
    logger.error('Report draft failed', { route: ROUTE, studyId: request.studyId, modality: study.modality, error: error.message });
    Sentry.captureException(error, { tags: { vertical: 'reportdraft', route: ROUTE }, extra: { studyId: request.studyId, modality: study.modality } });
    throw error;
  } finally {
    recordTiming('reportdraft.draft.duration', Date.now() - started, tags);
  }
}

module.exports = { createDraft, STUDIES };

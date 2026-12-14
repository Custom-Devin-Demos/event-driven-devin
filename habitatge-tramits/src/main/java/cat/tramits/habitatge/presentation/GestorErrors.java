package cat.tramits.habitatge.presentation;

import cat.tramits.habitatge.business.SollicitudInvalidaException;
import jakarta.servlet.http.HttpServletRequest;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

import java.util.LinkedHashMap;
import java.util.Map;

@RestControllerAdvice
public class GestorErrors {

    private static final Logger LOG = LoggerFactory.getLogger(GestorErrors.class);

    @ExceptionHandler(SollicitudInvalidaException.class)
    public ResponseEntity<Map<String, Object>> invalida(SollicitudInvalidaException e) {
        Map<String, Object> cos = new LinkedHashMap<>();
        cos.put("success", false);
        cos.put("code", "SOLLICITUD_INVALIDA");
        cos.put("camp", e.getCamp());
        cos.put("error", e.getMessage());
        return ResponseEntity.badRequest().body(cos);
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<Map<String, Object>> illegible(HttpMessageNotReadableException e) {
        return ResponseEntity.badRequest().body(Map.of(
                "success", false, "code", "SOLLICITUD_INVALIDA", "error", "Los datos enviados no son válidos."));
    }

    @ExceptionHandler(Exception.class)
    public ResponseEntity<Map<String, Object>> intern(Exception e, HttpServletRequest request) {
        LOG.error("Error no controlat a {} {}", request.getMethod(), request.getRequestURI(), e);
        StackTraceElement origen = e.getStackTrace().length > 0 ? e.getStackTrace()[0] : null;
        Map<String, Object> cos = new LinkedHashMap<>();
        cos.put("success", false);
        cos.put("code", "ERROR_INTERN");
        cos.put("error", "No se ha podido enviar la solicitud. Vuelva a intentarlo más tarde.");
        cos.put("exception", e.getClass().getName());
        cos.put("exceptionMessage", e.getMessage());
        cos.put("origen", origen == null ? null : origen.toString());
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(cos);
    }
}
